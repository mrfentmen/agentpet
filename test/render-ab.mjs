#!/usr/bin/env node
/**
 * A/B renderer — five pixel-sending variants in one kitty window, each
 * labeled with visible text, each pinned to its own screen row. The user
 * reports which letters showed images; every variant that lights up rules a
 * layer of the stack in, every one that stays dark narrows the suspect.
 *
 *   A  raw RGBA, f=32 (our current sendRawFrame path), single static frame
 *   B  same but three alternating frames (double-buffer animation feel)
 *   C  raw RGB, f=24 (alpha flattened — the kitty-motion format)
 *   D  raw RGBA, f=32, deliberately tiny 8x8 (chunking near-trivial)
 *   E  PNG, f=100 via sendFrame (the selftest path)
 *
 * Each variant is placed by explicit cursor row (no \x1b[H), so failure of
 * one variant cannot hide the others.
 */

import { write, sendRawFrame, sendRgbFrame, sendFrame } from "../src/kitty.mjs"
import { execFileSync } from "node:child_process"

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function label(row, text) {
  await write(`\x1b[${row};1H\x1b[40;1;97m                          === VARIANT ${text} ===\x1b[0m\r\x1b[${row + 1};1H`)
}

// fast hand-rolled torus for test pixels (no import cycles: 
// donut.mjs is standalone)
async function run() {
  await write(`\x1b[1;1H\x1b[45;1;97m AGENTPET A/B RENDER TEST — if you can read this, text works \x1b[0m\r\n`)
  await write(`isTTY=${process.stdout.isTTY} tmux=${!!process.env.TMUX}\r\n`)
  const { renderDonut } = await import("../src/donut.mjs")

  await delay(300)

  // A — single static RGBA frame, f=32
  await label(3, "A: static RGBA f=32")
  await sendRawFrame(renderDonut(96, 96, 1.05, 0.55), 96, 96, { home: false })
  await delay(1500)

  // B — three frames, fresh ids (double buffer)
  await label(13, "B: 3-frame anim RGBA f=32")
  for (let i = 0; i < 3; i++) {
    await sendRawFrame(renderDonut(96, 96, 1.05 + i * 0.35, 0.55), 96, 96, { home: false })
    await delay(400)
  }

  // C — RGB f=24 (flatten alpha onto dark blue), the kitty-motion format
  await label(23, "C: static RGB f=24")
  {
    const rgba = renderDonut(96, 96, 2.45, 0.9)
    const rgb = Buffer.alloc(96 * 96 * 3)
    for (let p = 0; p < 96 * 96; p++) {
      const a = rgba[p * 4 + 3] / 255
      rgb[p * 3] = rgba[p * 4] * a + 10 * (1 - a)
      rgb[p * 3 + 1] = rgba[p * 4 + 1] * a + 10 * (1 - a)
      rgb[p * 3 + 2] = rgba[p * 4 + 2] * a + 40 * (1 - a)
    }
    await sendRgbFrame(rgb, 96, 96, { home: false })
  }
  await delay(1500)

  // D — tiny 8x8 RGBA square
  await label(33, "D: tiny 8x8 RGBA f=32")
  {
    const tiny = Buffer.alloc(8 * 8 * 4)
    for (let p = 0; p < 64; p++) {
      tiny[p * 4] = 255
      tiny[p * 4 + 1] = 60
      tiny[p * 4 + 2] = 0
      tiny[p * 4 + 3] = 255
    }
    await sendRawFrame(tiny, 8, 8, { home: false })
  }
  await delay(1500)

  // E — PNG f=100
  await label(43, "E: PNG f=100")
  {
    const { encodePNG } = await import("../src/png.mjs")
    const png = encodePNG(96, 96, renderDonut(96, 96, 0.6, 0.3))
    await sendFrame(png, { id: 900, q: 1, home: false })
  }
  await delay(1500)

  // F — kitten icat reference: same PNG, kitty's own loader
  await label(53, "F: kitten icat reference")
  try {
    execFileSync("/Applications/kitty.app/Contents/MacOS/kitten", ["icat", "/Users/test/agentpet/shots/donut.png"], { stdio: "inherit" })
  } catch (e) {
    await write(`icat failed: ${e.message}\n`)
  }

  await write("\x1b[70;1H\x1b[41;1;97m DONE — which letters (A-F) showed pixels? \x1b[0m\n")
  process.exit(0)
}

run().catch((e) => {
  console.error(String(e && e.stack || e))
  process.exit(1)
})
