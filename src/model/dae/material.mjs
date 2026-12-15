/**
 * COLLADA (DAE) materials/effects/images -> agentpet materials.
 *
 * COLLADA spreads one material across three libraries: `library_materials`
 * points at an effect, the effect's `profile_COMMON` shader points at a
 * sampler, the sampler points at a surface, the surface points at an image.
 * This module follows that chain, keeps failures local (a missing texture must
 * not kill a model), and returns the same material shape as the glTF loader.
 */

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { attr, child, children, textOf } from "../xml.mjs"
import { decodeImage } from "../image.mjs"

const FLOATS = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g

function numbers(text, fallback = []) {
  const out = String(text || "").match(FLOATS)
  return out ? out.map(Number) : fallback
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v))
}

function colorOf(node) {
  if (!node) return null
  const c = numbers(textOf(node))
  if (c.length < 3) return null
  return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2]), clamp01(c.length > 3 ? c[3] : 1)]
}

function boolOf(text) {
  return /^(true|1)$/i.test(String(text || "").trim())
}

function firstDescendant(node, localName) {
  if (!node) return null
  const direct = child(node, localName)
  if (direct) return direct
  for (const c of node.children || []) {
    const found = firstDescendant(c, localName)
    if (found) return found
  }
  return null
}

function libraryItems(root, library, item) {
  const out = []
  for (const lib of children(root, library)) {
    for (const node of children(lib, item)) out.push(node)
  }
  return out
}

function readImages(root) {
  const out = new Map()
  for (const img of libraryItems(root, "library_images", "image")) {
    const id = attr(img, "id") || attr(img, "sid") || attr(img, "name")
    const init = child(img, "init_from")
    const path = init ? textOf(init).trim() : ""
    if (id && path) out.set(id, path)
  }
  return out
}

function readEffects(root) {
  const out = new Map()
  for (const eff of libraryItems(root, "library_effects", "effect")) {
    const id = attr(eff, "id")
    if (id) out.set(id, eff)
  }
  return out
}

function readParams(profile) {
  const out = new Map()
  for (const np of profile ? children(profile, "newparam") : []) {
    const sid = attr(np, "sid")
    if (sid) out.set(sid, np)
  }
  // A few exporters put newparams inside <technique>.
  const technique = profile ? child(profile, "technique") : null
  for (const np of technique ? children(technique, "newparam") : []) {
    const sid = attr(np, "sid")
    if (sid && !out.has(sid)) out.set(sid, np)
  }
  return out
}

async function resolveTexture(diffuse, profile, params, images, baseDir, loadImage) {
  if (!diffuse) return null
  const tex = child(diffuse, "texture") || child(diffuse, "image")
  if (!tex) return null

  let imageId = attr(tex, "texture") || attr(tex, "image") || textOf(tex).trim()
  if (!imageId) return null
  imageId = imageId.replace(/^#/, "")

  const samplerNode = params.get(imageId)
  if (samplerNode) {
    const sampler = child(samplerNode, "sampler2D")
    const source = sampler ? textOf(child(sampler, "source")).trim() : ""
    if (source) {
      const surfaceNode = params.get(source)
      const surface = surfaceNode ? child(surfaceNode, "surface") : null
      const init = surface ? child(surface, "init_from") : null
      imageId = init ? textOf(init).trim().replace(/^#/, "") || imageId : source
    }
  }

  let path = images.get(imageId) || imageId
  if (!path) return null
  path = String(path).trim().replace(/^file:\/\//, "")
  if (!path) return null
  const abs = path.startsWith("/") ? path : join(baseDir, path)

  try {
    if (loadImage) {
      const loaded = await loadImage(abs)
      if (loaded) return loaded
    }
    return decodeImage(await readFile(abs), { name: path })
  } catch {
    return null
  }
}

function shaderOf(technique) {
  if (!technique) return { name: null, node: null }
  for (const name of ["phong", "lambert", "blinn", "constant"]) {
    const node = child(technique, name)
    if (node) return { name, node }
  }
  return { name: null, node: null }
}

/** Strip a COLLADA URL fragment (`#id`) or return null. */
export function materialIdFromUrl(url) {
  if (typeof url !== "string") return null
  const value = url.trim()
  if (!value) return null
  return value.startsWith("#") ? value.slice(1) : value
}

/**
 * @param {object} root parsed COLLADA document
 * @param {{baseDir?: string, loadImage?: ((path:string)=>Promise<any>|any)|null}} [opts]
 * @returns {Promise<Map<string, object>>} materials keyed by material id
 */
export async function parseDaeMaterials(root, { baseDir = ".", loadImage = null } = {}) {
  const images = readImages(root)
  const effects = readEffects(root)
  const out = new Map()

  for (const material of libraryItems(root, "library_materials", "material")) {
    const id = attr(material, "id") || attr(material, "name") || "material"
    const name = attr(material, "name") || id
    const entry = {
      name,
      baseColor: [0.8, 0.8, 0.8, 1],
      texture: null,
      doubleSided: false,
      unlit: false,
    }

    const instance = child(material, "instance_effect")
    const effect = instance ? effects.get(materialIdFromUrl(attr(instance, "url"))) : null
    const profile = effect ? child(effect, "profile_COMMON") : null

    if (profile) {
      const params = readParams(profile)
      const technique = child(profile, "technique")
      const shader = shaderOf(technique)
      if (shader.node) {
        entry.unlit = shader.name === "constant"
        const diffuse = child(shader.node, "diffuse")
        const color = diffuse ? colorOf(child(diffuse, "color")) : null
        if (color) entry.baseColor = color
        entry.texture = await resolveTexture(diffuse, profile, params, images, baseDir, loadImage)

        const transparency = firstDescendant(shader.node, "transparency")
        const t = transparency ? numbers(textOf(child(transparency, "float")), [])[0] : undefined
        if (Number.isFinite(t)) entry.baseColor[3] = clamp01(1 - t)
        else {
          const transparent = firstDescendant(shader.node, "transparent")
          const tc = transparent ? colorOf(child(transparent, "color")) : null
          if (tc) entry.baseColor[3] = tc[3]
        }
      }

      const sided = firstDescendant(profile, "double_sided")
      if (sided) entry.doubleSided = boolOf(textOf(sided))
    }

    out.set(id, entry)
  }
  return out
}
