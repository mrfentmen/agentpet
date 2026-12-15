/**
 * The normalized model contract every loader produces.
 *
 * Nothing downstream knows whether a model came from glTF, OBJ or a test
 * fixture: all of them become this document. Arrays are typed arrays so the
 * renderer can skin and light thousands of vertices without allocating per
 * frame.
 *
 * @typedef {Object} ModelMaterial
 * @property {string} name
 * @property {number[]} baseColor       rgba, 0..1
 * @property {{width:number,height:number,rgba:Uint8Array}|null} texture
 * @property {boolean} doubleSided
 * @property {boolean} unlit
 * @property {"OPAQUE"|"MASK"|"BLEND"} [alphaMode]
 * @property {number} [alphaCutoff]
 *
 * @typedef {Object} ModelMesh
 * @property {string} name
 * @property {Float32Array} positions   xyz per vertex
 * @property {Float32Array} normals     xyz per vertex
 * @property {Float32Array|null} uvs    uv per vertex
 * @property {Uint32Array} indices
 * @property {number} material          index into model.materials
 * @property {number|null} node         node index that owns this mesh
 * @property {number|null} skin         skin index for skinning
 * @property {Uint16Array|null} joints  ivec4 joint indices per vertex
 * @property {Float32Array|null} weights vec4 weights per vertex
 * @property {Float32Array} [colors]    optional rgb vertex colors
 *
 * @typedef {Object} ModelNode
 * @property {string} name
 * @property {number} parent            -1 for roots
 * @property {number[]} translation
 * @property {number[]} rotation       quaternion xyzw
 * @property {number[]} scale
 * @property {Float32Array|null} matrix explicit local matrix, overrides TRS
 * @property {number|null} mesh
 * @property {number|null} skin
 *
 * @typedef {Object} ModelSkin
 * @property {string} name
 * @property {number[]} joints
 * @property {Float32Array} inverseBindMatrices  16 floats per joint
 * @property {number|null} skeleton
 *
 * @typedef {Object} ModelAnimationChannel
 * @property {number} node
 * @property {"translation"|"rotation"|"scale"|"weights"} path
 * @property {Float32Array} times
 * @property {Float32Array} values
 * @property {"LINEAR"|"STEP"|"CUBICSPLINE"} interpolation
 * @property {number} [itemSize]       3 or 4 for TRS targets
 *
 * @typedef {Object} ModelAnimation
 * @property {string} name
 * @property {ModelAnimationChannel[]} channels
 *
 * @typedef {Object} Model
 * @property {number} version
 * @property {string} name
 * @property {string} source
 * @property {string} format
 * @property {ModelMesh[]} meshes
 * @property {ModelMaterial[]} materials
 * @property {ModelNode[]} nodes
 * @property {ModelSkin[]} skins
 * @property {ModelAnimation[]} animations
 * @property {{min:number[],max:number[]}} bounds
 * @property {number} defaultScene
 * @property {"Y_UP"|"Z_UP"} [upAxis]
 * @property {string[]} [warnings]
 */

export const MODEL_VERSION = 1

/** @returns {Model} */
export function emptyModel({ name = "model", source = "", format = "unknown" } = {}) {
  return {
    version: MODEL_VERSION,
    name,
    source,
    format,
    meshes: [],
    materials: [],
    nodes: [],
    skins: [],
    animations: [],
    bounds: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
    defaultScene: 0,
    upAxis: "Y_UP",
  }
}

export function emptyMaterial(name = "material") {
  return {
    name,
    baseColor: [0.78, 0.78, 0.78, 1],
    texture: null,
    doubleSided: false,
    unlit: false,
  }
}

export function emptyNode(name = "node") {
  return {
    name,
    parent: -1,
    translation: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    matrix: null,
    mesh: null,
    skin: null,
  }
}

/** Recompute bounds from mesh vertex positions (node transforms ignored). */
export function computeBounds(model) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const mesh of model.meshes) {
    const p = mesh.positions
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < min[k]) min[k] = p[i + k]
        if (p[i + k] > max[k]) max[k] = p[i + k]
      }
    }
  }
  if (!Number.isFinite(min[0])) {
    min[0] = min[1] = min[2] = -0.5
    max[0] = max[1] = max[2] = 0.5
  }
  model.bounds = { min, max }
  return model.bounds
}

/** Human-readable stats used by `pet model info` and the load log. */
export function modelStats(model) {
  let vertices = 0
  let triangles = 0
  for (const m of model.meshes) {
    vertices += m.positions.length / 3
    triangles += m.indices.length / 3
  }
  return {
    name: model.name,
    format: model.format,
    meshes: model.meshes.length,
    vertices,
    triangles,
    materials: model.materials.length,
    textures: model.materials.filter((m) => m.texture).length,
    nodes: model.nodes.length,
    skins: model.skins.length,
    joints: model.skins.reduce((n, s) => n + s.joints.length, 0),
    animations: model.animations.map((a) => ({ name: a.name, channels: a.channels.length })),
    bounds: model.bounds,
  }
}
