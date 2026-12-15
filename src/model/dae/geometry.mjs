/**
 * COLLADA geometry -> flat corner arrays.
 *
 * COLLADA stores one global source per attribute and an interleaved `<p>` index
 * list per primitive, where the interleave stride is the largest input offset.
 * This module expands every face corner into its own vertex (like the OBJ
 * loader) so normals/UVs stay correct and the renderer needs no index layout
 * beyond POSITION/NORMAL/TEXCOORD_0.
 */

import { child, children, attr, textOf } from "../xml.mjs"

const FLOAT_ARRAY = ["float_array"]
const NAME_ARRAY = ["Name_array", "IDREF_array"]
const PRIMITIVES = ["triangles", "polylist", "polygons", "tristrips", "trifans"]

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const hash = (url) => String(url || "").replace(/^#/, "").trim()

function firstChild(node, names) {
  for (const name of names) {
    const found = child(node, name)
    if (found) return found
  }
  return null
}

function numbers(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).map(Number)
}

function strings(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean)
}

/**
 * Parse a `<source>` (or a bare accessor source) into values + layout.
 * `offset`/`stride` follow the accessor, so `value(i,c)` is
 * `values[offset + i*stride + c]`.
 */
export function parseSource(sourceNode) {
  if (!sourceNode) throw new Error("COLLADA source is missing")
  const id = attr(sourceNode, "id") || ""
  const arrayNode = firstChild(sourceNode, [...FLOAT_ARRAY, ...NAME_ARRAY])
  if (!arrayNode) throw new Error(`COLLADA source ${id || "(anonymous)"} has no array`)
  const kind = FLOAT_ARRAY.includes(arrayNode.name.replace(/^.*:/, "")) ? "float" : "name"
  const raw = textOf(arrayNode)
  const values = kind === "float" ? Float64Array.from(numbers(raw)) : strings(raw)

  const technique = child(sourceNode, "technique_common")
  const accessor = technique ? child(technique, "accessor") : null
  const params = accessor
    ? children(accessor, "param").map((p) => attr(p, "name") || attr(p, "type") || "")
    : []
  const stride = accessor ? (Number(attr(accessor, "stride")) || params.length || 1) : (params.length || 1)
  const offset = accessor ? (Number(attr(accessor, "offset")) || 0) : 0
  const count = accessor
    ? (Number(attr(accessor, "count")) || Math.floor((values.length - offset) / stride))
    : Math.floor(values.length / stride)

  if (kind === "float" && values.length < offset + count * stride) {
    throw new Error(`COLLADA source ${id || "(anonymous)"}: accessor reads past its array`)
  }
  return { id, values, count, stride, offset, params, kind }
}

/** Direct `<source>` children of `<mesh>` (or a geometry node). */
export function parseSources(geometryNode) {
  const mesh = child(geometryNode, "mesh") || geometryNode
  const out = new Map()
  for (const node of children(mesh, "source")) {
    const source = parseSource(node)
    if (source.id) out.set(source.id, source)
  }
  return out
}

function verticesById(geometryNode) {
  const mesh = child(geometryNode, "mesh") || geometryNode
  const out = new Map()
  for (const node of children(mesh, "vertices")) {
    const id = attr(node, "id")
    if (id) out.set(id, node)
  }
  return out
}

/** Resolve one primitive input, including the `<vertices>` indirection. */
function layoutOf(prim, sources, vertices) {
  const entries = []
  for (const input of children(prim, "input")) {
    const semantic = attr(input, "semantic")
    const sourceId = hash(attr(input, "source"))
    const offset = Number(attr(input, "offset")) || 0
    if (semantic === "VERTEX") {
      const vnode = vertices.get(sourceId)
      if (vnode) {
        for (const vin of children(vnode, "input")) {
          const vsem = attr(vin, "semantic")
          const vsource = hash(attr(vin, "source"))
          if (["POSITION", "NORMAL", "TEXCOORD"].includes(vsem)) {
            entries.push({ semantic: vsem, sourceId: vsource, offset, set: Number(attr(vin, "set")) || 0 })
          }
        }
      }
      continue
    }
    if (["POSITION", "NORMAL", "TEXCOORD"].includes(semantic)) {
      entries.push({ semantic, sourceId, offset, set: Number(attr(input, "set")) || 0 })
    }
  }

  // Prefer TEXCOORD set 0, but accept the first set if the file only has set 1.
  const tex = entries.filter((e) => e.semantic === "TEXCOORD")
  if (tex.length > 1) {
    const zero = tex.find((e) => e.set === 0) || tex[0]
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].semantic === "TEXCOORD" && entries[i] !== zero) entries.splice(i, 1)
    }
  }

  for (const entry of entries) {
    const source = sources.get(entry.sourceId)
    if (!source) throw new Error(`COLLADA primitive references missing source #${entry.sourceId}`)
    if (source.kind !== "float") throw new Error(`COLLADA ${entry.semantic} source ${entry.sourceId} is not numeric`)
    entry.source = source
  }
  return entries
}

function component(source, index, component) {
  if (index < 0 || index >= source.count) {
    throw new Error(`COLLADA index ${index} outside source ${source.id} (${source.count})`)
  }
  return source.values[source.offset + index * source.stride + component]
}

function readCorner(p, at, layout) {
  const out = {}
  for (const entry of layout) {
    const index = p[at + entry.offset]
    if (!Number.isInteger(index) || index < 0) throw new Error("COLLADA primitive has an invalid index")
    out[entry.semantic] = { index, source: entry.source }
  }
  if (!out.POSITION) throw new Error("COLLADA primitive has no POSITION")
  return out
}

function emit(corner, out) {
  const pos = corner.POSITION
  out.positionIndices.push(pos.index)
  out.positions.push(
    component(pos.source, pos.index, 0),
    component(pos.source, pos.index, 1),
    component(pos.source, pos.index, 2),
  )
  if (corner.NORMAL) {
    out.normals.push(
      component(corner.NORMAL.source, corner.NORMAL.index, 0),
      component(corner.NORMAL.source, corner.NORMAL.index, 1),
      component(corner.NORMAL.source, corner.NORMAL.index, 2),
    )
  } else out.hasNormals = false
  if (corner.TEXCOORD) {
    out.uvs.push(
      component(corner.TEXCOORD.source, corner.TEXCOORD.index, 0),
      component(corner.TEXCOORD.source, corner.TEXCOORD.index, 1),
    )
  } else out.hasUvs = false
  return out.positions.length / 3 - 1
}

function addTriangle(a, b, c, out) {
  out.indices.push(a, b, c)
  out.triangles++
}

function finish(out, prim) {
  if (out.triangles === 0) throw new Error("COLLADA primitive has no triangles")
  return {
    positions: Float32Array.from(out.positions),
    normals: out.hasNormals ? Float32Array.from(out.normals) : null,
    uvs: out.hasUvs ? Float32Array.from(out.uvs) : null,
    indices: Uint32Array.from(out.indices),
    // Original POSITION index per expanded corner. DAE skin weights are per
    // original vertex, not per corner, so the controller needs this mapping.
    positionIndices: Uint32Array.from(out.positionIndices),
    materialSymbol: attr(prim, "material") || null,
  }
}

/**
 * Parse `<triangles>`, `<polylist>`, `<polygons>`, `<tristrips>` or `<trifans>`.
 * `vertices` maps `<vertices id>` to its XML node; it is optional for callers
 * that pass a source map where the VERTEX id is already a source.
 */
export function parsePrimitive(prim, sources, vertices = new Map()) {
  const name = prim.name.replace(/^.*:/, "")
  if (!PRIMITIVES.includes(name)) {
    throw new Error(`COLLADA primitive ${name} is not supported (need triangles/polylist/polygons/tristrips/trifans)`)
  }
  const layout = layoutOf(prim, sources, vertices)
  if (!layout.some((e) => e.semantic === "POSITION")) {
    // A VERTEX input that could not be resolved is the usual cause.
    throw new Error("COLLADA primitive has no POSITION")
  }
  const maxOffset = Math.max(0, ...layout.map((e) => e.offset))
  const stride = maxOffset + 1
  const out = {
    positions: [], normals: [], uvs: [], indices: [], positionIndices: [],
    hasNormals: layout.some((e) => e.semantic === "NORMAL"),
    hasUvs: layout.some((e) => e.semantic === "TEXCOORD"),
    triangles: 0,
  }

  if (name === "triangles") {
    const count = Number(attr(prim, "count")) || 0
    const p = numbers(textOf(child(prim, "p")))
    const corners = Math.floor(p.length / stride)
    const triangles = count || Math.floor(corners / 3)
    if (corners < triangles * 3) throw new Error("COLLADA triangles: short <p> list")
    for (let t = 0; t < triangles; t++) {
      const base = t * 3 * stride
      const a = emit(readCorner(p, base, layout), out)
      const b = emit(readCorner(p, base + stride, layout), out)
      const c = emit(readCorner(p, base + 2 * stride, layout), out)
      addTriangle(a, b, c, out)
    }
  } else if (name === "polylist") {
    const vcount = numbers(textOf(child(prim, "vcount")))
    const p = numbers(textOf(child(prim, "p")))
    let at = 0
    for (const n of vcount) {
      if (!Number.isInteger(n) || n < 3) throw new Error("COLLADA polylist has a bad vcount")
      const ring = []
      for (let i = 0; i < n; i++) ring.push(emit(readCorner(p, at + i * stride, layout), out))
      at += n * stride
      for (let i = 1; i < ring.length - 1; i++) addTriangle(ring[0], ring[i], ring[i + 1], out)
    }
  } else if (name === "tristrips" || name === "trifans") {
    // Each <p> is one strip/fan. Strips alternate winding every triangle.
    for (const pnode of children(prim, "p")) {
      const p = numbers(textOf(pnode))
      const n = Math.floor(p.length / stride)
      if (n < 3) continue
      const ring = []
      for (let i = 0; i < n; i++) ring.push(emit(readCorner(p, i * stride, layout), out))
      if (name === "trifans") {
        for (let i = 1; i < ring.length - 1; i++) addTriangle(ring[0], ring[i], ring[i + 1], out)
      } else {
        for (let i = 0; i < ring.length - 2; i++) {
          if (i % 2 === 0) addTriangle(ring[i], ring[i + 1], ring[i + 2], out)
          else addTriangle(ring[i + 1], ring[i], ring[i + 2], out)
        }
      }
    }
  } else {
    // <polygons> is a sequence of <p> elements, one polygon each.
    const polys = children(prim, "p")
    for (const pnode of polys) {
      const p = numbers(textOf(pnode))
      const n = Math.floor(p.length / stride)
      if (n < 3) continue
      const ring = []
      for (let i = 0; i < n; i++) ring.push(emit(readCorner(p, i * stride, layout), out))
      for (let i = 1; i < ring.length - 1; i++) addTriangle(ring[0], ring[i], ring[i + 1], out)
    }
  }

  return finish(out, prim)
}

/** Parse one `<geometry>` into primitives. */
export function parseGeometry(geometryNode) {
  const mesh = child(geometryNode, "mesh")
  if (!mesh) throw new Error(`COLLADA geometry ${attr(geometryNode, "id") || ""} has no <mesh>`)
  const sources = parseSources(geometryNode)
  const vertices = verticesById(geometryNode)
  const primitives = []
  for (const prim of mesh.children) {
    const name = prim.name.replace(/^.*:/, "")
    if (!PRIMITIVES.includes(name)) continue
    primitives.push(parsePrimitive(prim, sources, vertices))
  }
  return {
    id: attr(geometryNode, "id") || "",
    name: attr(geometryNode, "name") || attr(geometryNode, "id") || "geometry",
    primitives,
  }
}
