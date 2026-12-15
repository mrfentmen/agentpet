/**
 * Synthetic COLLADA fixtures. These mirror the structure Blender exports for a
 * small character: geometry sources, a visual scene, a skin controller and one
 * animation channel. No external asset or licence is involved.
 */

const CUBE_POS = [
  -0.25, 0, -0.2, 0.25, 0, -0.2, 0.25, 0, 0.2, -0.25, 0, 0.2,
  -0.25, 1.5, -0.2, 0.25, 1.5, -0.2, 0.25, 1.5, 0.2, -0.25, 1.5, 0.2,
]
const CUBE_NOR = (() => {
  const out = []
  for (let i = 0; i < CUBE_POS.length; i += 3) {
    const x = CUBE_POS[i], y = CUBE_POS[i + 1] - 0.75, z = CUBE_POS[i + 2]
    const l = Math.hypot(x, y, z) || 1
    out.push(x / l, y / l, z / l)
  }
  return out
})()
const CUBE_IDX = [
  3, 2, 6, 3, 6, 7, 1, 0, 4, 1, 4, 5, 2, 1, 5, 2, 5, 6,
  0, 3, 7, 0, 7, 4, 4, 5, 6, 4, 6, 7, 0, 3, 2, 0, 2, 1,
]
const IBM = [
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1.5, 0, 1,
]

const nums = (a) => a.map((v) => Number(v.toFixed(6))).join(" ")

function source(id, values, count, stride, params) {
  const n = values.length
  return `
    <source id="${id}">
      <float_array id="${id}-array" count="${n}">${nums(values)}</float_array>
      <technique_common>
        <accessor source="#${id}-array" count="${count}" stride="${stride}">
          ${params.map((p) => `<param name="${p}" type="float"/>`).join("")}
        </accessor>
      </technique_common>
    </source>`
}

function materialXml() {
  return `
  <library_effects>
    <effect id="Mat-effect">
      <profile_COMMON>
        <technique sid="common">
          <lambert>
            <diffuse><color>0.9 0.2 0.15 1</color></diffuse>
          </lambert>
        </technique>
      </profile_COMMON>
    </effect>
  </library_effects>
  <library_materials>
    <material id="Mat" name="Red"><instance_effect url="#Mat-effect"/></material>
  </library_materials>`
}

function geometryXml(id = "CubeMesh", name = "Cube") {
  return `
  <library_geometries>
    <geometry id="${id}" name="${name}">
      <mesh>
        ${source(`${id}-pos`, CUBE_POS, 8, 3, ["X", "Y", "Z"])}
        ${source(`${id}-norm`, CUBE_NOR, 8, 3, ["X", "Y", "Z"])}
        <vertices id="${id}-verts">
          <input semantic="POSITION" source="#${id}-pos"/>
          <input semantic="NORMAL" source="#${id}-norm"/>
        </vertices>
        <triangles material="Mat" count="12">
          <input semantic="VERTEX" source="#${id}-verts" offset="0"/>
          <p>${CUBE_IDX.join(" ")}</p>
        </triangles>
      </mesh>
    </geometry>
  </library_geometries>`
}

export function makeStaticDae() {
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><up_axis>Y_UP</up_axis></asset>
  ${materialXml()}
  ${geometryXml()}
  <library_visual_scenes>
    <visual_scene id="Scene" name="Scene">
      <node id="CubeNode" name="Cube">
        <instance_geometry url="#CubeMesh">
          <bind_material>
            <technique_common>
              <instance_material symbol="Mat" target="#Mat"/>
            </technique_common>
          </bind_material>
        </instance_geometry>
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#Scene"/></scene>
</COLLADA>`
}

export function makeSkinnedDae() {
  const jointNames = `Hips Spine`
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><up_axis>Y_UP</up_axis></asset>
  ${materialXml()}
  ${geometryXml("BodyMesh", "Body")}
  <library_controllers>
    <controller id="BodySkin" name="BodySkin">
      <skin source="#BodyMesh">
        <bind_shape_matrix>1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1</bind_shape_matrix>
        <source id="BodySkin-joints">
          <Name_array id="BodySkin-joints-array" count="2">${jointNames}</Name_array>
          <technique_common>
            <accessor source="#BodySkin-joints-array" count="2" stride="1"><param name="JOINT" type="name"/></accessor>
          </technique_common>
        </source>
        <source id="BodySkin-ibm">
          <float_array id="BodySkin-ibm-array" count="32">${nums(IBM)}</float_array>
          <technique_common>
            <accessor source="#BodySkin-ibm-array" count="2" stride="16"><param name="TRANSFORM" type="float4x4"/></accessor>
          </technique_common>
        </source>
        <source id="BodySkin-weights">
          <float_array id="BodySkin-weights-array" count="8">1 1 1 1 1 1 1 1</float_array>
          <technique_common>
            <accessor source="#BodySkin-weights-array" count="8" stride="1"><param name="WEIGHT" type="float"/></accessor>
          </technique_common>
        </source>
        <source id="BodySkin-jointidx">
          <Name_array id="BodySkin-jointidx-array" count="2">${jointNames}</Name_array>
          <technique_common>
            <accessor source="#BodySkin-jointidx-array" count="2" stride="1"><param name="JOINT" type="name"/></accessor>
          </technique_common>
        </source>
        <joints>
          <input semantic="JOINT" source="#BodySkin-joints"/>
          <input semantic="INV_BIND_MATRIX" source="#BodySkin-ibm"/>
        </joints>
        <vertex_weights count="8">
          <input semantic="JOINTS" source="#BodySkin-jointidx" offset="0"/>
          <input semantic="WEIGHTS" source="#BodySkin-weights" offset="1"/>
          <vcount>1 1 1 1 1 1 1 1</vcount>
          <v>0 0 0 0 0 0 0 0 1 0 1 0 1 0 1 0</v>
        </vertex_weights>
      </skin>
    </controller>
  </library_controllers>
  <library_animations>
    <animation id="ollie" name="ollie">
      <source id="anim-input">
        <float_array id="anim-input-array" count="2">0 1</float_array>
        <technique_common>
          <accessor source="#anim-input-array" count="2" stride="1"><param name="TIME" type="float"/></accessor>
        </technique_common>
      </source>
      <source id="anim-output">
        <float_array id="anim-output-array" count="8">0 0 1 0 0 0 1 90</float_array>
        <technique_common>
          <accessor source="#anim-output-array" count="2" stride="4">
            <param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/><param name="ANGLE" type="float"/>
          </accessor>
        </technique_common>
      </source>
      <sampler id="anim-sampler">
        <input semantic="INPUT" source="#anim-input"/>
        <output semantic="OUTPUT" source="#anim-output"/>
      </sampler>
      <channel source="#anim-sampler" target="Spine/rotate"/>
    </animation>
  </library_animations>
  <library_visual_scenes>
    <visual_scene id="Scene" name="Scene">
      <node id="Hips" sid="Hips" name="Hips" type="JOINT">
        <translate>0 0 0</translate>
        <node id="Spine" sid="Spine" name="Spine" type="JOINT"><translate>0 1.5 0</translate></node>
      </node>
      <node id="Body" name="Body">
        <instance_controller url="#BodySkin">
          <skeleton>#Hips</skeleton>
          <bind_material>
            <technique_common><instance_material symbol="Mat" target="#Mat"/></technique_common>
          </bind_material>
        </instance_controller>
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#Scene"/></scene>
</COLLADA>`
}

/** Static mesh built from <tristrips> and <trifans> instead of <triangles>. */
export function makeStripDae() {
  const id = "StripMesh"
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><up_axis>Y_UP</up_axis></asset>
  ${materialXml()}
  <library_geometries>
    <geometry id="${id}" name="Strip">
      <mesh>
        ${source(`${id}-pos`, CUBE_POS, 8, 3, ["X", "Y", "Z"])}
        <vertices id="${id}-verts">
          <input semantic="POSITION" source="#${id}-pos"/>
        </vertices>
        <tristrips material="Mat" count="4">
          <input semantic="VERTEX" source="#${id}-verts" offset="0"/>
          <p>0 1 5 4 7 6</p>
        </tristrips>
        <trifans material="Mat" count="3">
          <input semantic="VERTEX" source="#${id}-verts" offset="0"/>
          <p>0 1 5 4 3</p>
        </trifans>
      </mesh>
    </geometry>
  </library_geometries>
  <library_visual_scenes>
    <visual_scene id="Scene" name="Scene">
      <node id="StripNode" name="Strip">
        <instance_geometry url="#${id}">
          <bind_material>
            <technique_common>
              <instance_material symbol="Mat" target="#Mat"/>
            </technique_common>
          </bind_material>
        </instance_geometry>
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#Scene"/></scene>
</COLLADA>`
}

/** Static cube behind a <morph> controller (base geometry, one ignored target). */
export function makeMorphDae() {
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><up_axis>Y_UP</up_axis></asset>
  ${materialXml()}
  ${geometryXml("CubeMesh", "Cube")}
  <library_controllers>
    <controller id="CubeMorph" name="CubeMorph">
      <morph source="#CubeMesh" method="NORMALIZED">
        <source id="morph-targets">
          <IDREF_array id="morph-targets-array" count="1">CubeMesh</IDREF_array>
          <technique_common>
            <accessor source="#morph-targets-array" count="1" stride="1">
              <param name="MORPH_TARGET" type="IDREF"/>
            </accessor>
          </technique_common>
        </source>
        <source id="morph-weights">
          <float_array id="morph-weights-array" count="1">0</float_array>
          <technique_common>
            <accessor source="#morph-weights-array" count="1" stride="1">
              <param name="MORPH_WEIGHT" type="float"/>
            </accessor>
          </technique_common>
        </source>
        <targets>
          <input semantic="MORPH_TARGET" source="#morph-targets"/>
          <input semantic="MORPH_WEIGHT" source="#morph-weights"/>
        </targets>
      </morph>
    </controller>
  </library_controllers>
  <library_visual_scenes>
    <visual_scene id="Scene" name="Scene">
      <node id="CubeNode" name="Cube">
        <instance_controller url="#CubeMorph">
          <bind_material>
            <technique_common><instance_material symbol="Mat" target="#Mat"/></technique_common>
          </bind_material>
        </instance_controller>
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#Scene"/></scene>
</COLLADA>`
}

/** Skinned cube whose one animation sampler asks for BEZIER interpolation. */
export function makeBezierDae() {
  return makeSkinnedDae().replace('<sampler id="anim-sampler">', '<sampler id="anim-sampler" interpolation="BEZIER">')
}

/** Static cube reused through <instance_node>, including a nested and a recursive one. */
export function makeInstancedDae() {
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><up_axis>Y_UP</up_axis></asset>
  ${materialXml()}
  ${geometryXml("CubeMesh", "Cube")}
  <library_nodes>
    <node id="Lamp" name="Lamp">
      <translate>0 1 0</translate>
      <instance_geometry url="#CubeMesh">
        <bind_material>
          <technique_common><instance_material symbol="Mat" target="#Mat"/></technique_common>
        </bind_material>
      </instance_geometry>
    </node>
    <node id="LampRow" name="LampRow">
      <translate>-1 0 0</translate>
      <node id="LampRowSlot" name="LampRowSlot">
        <instance_node url="#Lamp"/>
      </node>
    </node>
    <node id="Loop" name="Loop">
      <node id="LoopSlot" name="LoopSlot"><instance_node url="#Loop"/></node>
    </node>
  </library_nodes>
  <library_visual_scenes>
    <visual_scene id="Scene" name="Scene">
      <node id="Props" name="Props">
        <instance_node url="#LampRow"/>
        <instance_node url="#Loop"/>
        <node id="Direct" name="Direct">
          <translate>1 0 0</translate>
          <instance_node url="#Lamp"/>
        </node>
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#Scene"/></scene>
</COLLADA>`
}

/** A Z-up variant of the static cube (positions unchanged; up_axis changes). */
export function makeZUpDae() {
  return makeStaticDae().replace("<up_axis>Y_UP</up_axis>", "<up_axis>Z_UP</up_axis>")
}
