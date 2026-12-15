/**
 * Minimal XML parser for COLLADA.
 *
 * COLLADA files are XML, but the project has no runtime dependencies and a
 * full DOM is unnecessary: a tag/attribute/text tree plus a few query helpers
 * covers libraries, sources, primitives, scenes and controllers. DOCTYPE
 * entities are deliberately not expanded (no external entity resolution).
 */

/** Decode the five XML entities plus numeric character references. */
export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X"
      const n = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole
    }
    if (body === "amp") return "&"
    if (body === "lt") return "<"
    if (body === "gt") return ">"
    if (body === "quot") return "\""
    if (body === "apos") return "'"
    return whole
  })
}

export function localName(name) {
  if (typeof name !== "string") return ""
  const i = name.lastIndexOf(":")
  return i >= 0 ? name.slice(i + 1) : name
}

function node(name) {
  return { name, attrs: {}, children: [], text: "" }
}

function findTagEnd(text, start) {
  let quote = null
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === "\"" || c === "'") {
      quote = c
    } else if (c === ">") {
      return i
    }
  }
  return -1
}

function parseAttrs(raw) {
  const attrs = {}
  let i = 0
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i++
    if (i >= raw.length) break
    let start = i
    while (i < raw.length && !/[\s=]/.test(raw[i])) i++
    const name = raw.slice(start, i)
    if (!name) break
    while (i < raw.length && /\s/.test(raw[i])) i++
    if (raw[i] !== "=") throw new Error(`XML: attribute ${name} is missing a value`)
    i++
    while (i < raw.length && /\s/.test(raw[i])) i++
    const q = raw[i]
    if (q !== "\"" && q !== "'") throw new Error(`XML: attribute ${name} has no quoted value`)
    i++
    start = i
    while (i < raw.length && raw[i] !== q) i++
    if (i >= raw.length) throw new Error(`XML: unterminated attribute ${name}`)
    attrs[name] = decodeEntities(raw.slice(start, i))
    i++
  }
  return attrs
}

/**
 * Parse an XML document. Returns the root element. Text is kept only as direct
 * text on each element; `textOf` is the convenient accessor for leaf values.
 */
export function parseXml(text) {
  if (typeof text !== "string") throw new TypeError("XML: expected a string")
  const src = text.replace(/^\uFEFF/, "")
  if (!src.trim()) throw new Error("XML: empty document")

  let root = null
  const stack = []
  const current = () => stack[stack.length - 1]
  const appendText = (value) => {
    if (!current() || !value) return
    current().text += decodeEntities(value)
  }

  let i = 0
  while (i < src.length) {
    const lt = src.indexOf("<", i)
    if (lt < 0) {
      appendText(src.slice(i))
      break
    }
    if (lt > i) appendText(src.slice(i, lt))

    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4)
      if (end < 0) throw new Error("XML: unterminated comment")
      i = end + 3
      continue
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9)
      if (end < 0) throw new Error("XML: unterminated CDATA")
      appendText(src.slice(lt + 9, end))
      i = end + 3
      continue
    }
    if (src.startsWith("<?", lt)) {
      const end = src.indexOf("?>", lt + 2)
      if (end < 0) throw new Error("XML: unterminated processing instruction")
      i = end + 2
      continue
    }
    if (src.startsWith("<!DOCTYPE", lt) || src.startsWith("<!doctype", lt)) {
      const end = findTagEnd(src, lt + 9)
      if (end < 0) throw new Error("XML: unterminated DOCTYPE")
      i = end + 1
      continue
    }

    const end = findTagEnd(src, lt + 1)
    if (end < 0) throw new Error(`XML: unterminated tag at byte ${lt}`)
    let inner = src.slice(lt + 1, end)

    if (inner.startsWith("/")) {
      const name = inner.slice(1).trim()
      const open = current()
      if (!open) throw new Error(`XML: unexpected closing </${name}>`)
      if (open.name !== name && localName(open.name) !== localName(name)) {
        throw new Error(`XML: closing </${name}> does not match <${open.name}>`)
      }
      stack.pop()
      i = end + 1
      continue
    }

    let selfClosing = false
    if (inner.endsWith("/")) {
      selfClosing = true
      inner = inner.slice(0, -1)
    }
    const m = /^([^\s/>]+)/.exec(inner)
    if (!m) throw new Error(`XML: empty tag at byte ${lt}`)
    const name = m[1]
    const attrs = parseAttrs(inner.slice(m[0].length))
    const el = node(name)
    el.attrs = attrs
    if (current()) current().children.push(el)
    else {
      if (root) throw new Error(`XML: multiple root elements (<${root.name}> and <${name}>)`)
      root = el
    }
    if (!selfClosing) stack.push(el)
    i = end + 1
  }

  if (stack.length > 0) throw new Error(`XML: unclosed <${stack[stack.length - 1].name}>`)
  if (!root) throw new Error("XML: no root element")
  return root
}

export function children(nodeValue, local) {
  if (!nodeValue) return []
  return nodeValue.children.filter((c) => localName(c.name) === local)
}

export function child(nodeValue, local) {
  return children(nodeValue, local)[0] || null
}

export function attr(nodeValue, name) {
  if (!nodeValue || !nodeValue.attrs) return null
  if (Object.prototype.hasOwnProperty.call(nodeValue.attrs, name)) return nodeValue.attrs[name]
  for (const key of Object.keys(nodeValue.attrs)) {
    if (localName(key) === name) return nodeValue.attrs[key]
  }
  return null
}

export function textOf(nodeValue) {
  return nodeValue && typeof nodeValue.text === "string" ? nodeValue.text.trim() : ""
}

export function findAll(nodeValue, local) {
  const out = []
  const walk = (n) => {
    if (!n) return
    if (localName(n.name) === local) out.push(n)
    for (const c of n.children) walk(c)
  }
  walk(nodeValue)
  return out
}

export function indexById(root) {
  const map = new Map()
  const walk = (n) => {
    if (!n) return
    const id = attr(n, "id")
    if (id) map.set(id, n)
    for (const c of n.children) walk(c)
  }
  walk(root)
  return map
}
