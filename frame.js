/*
 * Based on the TeaVM playground run frame.
 * Copyright 2017 Alexey Andreev.
 * Licensed under the Apache License, Version 2.0.
 */

import { load } from "./compiler.wasm-runtime.js";

Error.stackTraceLimit = 100;

window.addEventListener("message", async (event) => {
  const request = event.data || {};
  if (!request.code) {
    return;
  }

  let module;
  try {
    module = await load(request.code, {
      installImports(imports) {
        imports.teavmConsole = imports.teavmConsole || {};
        imports.teavmConsole.putcharStdout = putStdout;
        imports.teavmConsole.putcharStderr = putStderr;
      }
    });
  }
  catch (error) {
    window.parent.postMessage({
      command: "failed",
      errorMessage: error?.message || String(error)
    }, "*");
    return;
  }

  try {
    window.parent.postMessage({ command: "loaded" }, "*");
    module.exports.main([]);
    flushStdout();
    flushStderr();
    window.parent.postMessage({ command: "finished" }, "*");
  }
  catch (error) {
    flushStdout();
    flushStderr();
    window.parent.postMessage({
      command: "failed",
      errorMessage: error?.stack || error?.message || String(error)
    }, "*");
  }
});

export function start() {
  window.parent.postMessage({ command: "ready" }, "*");
}

let stdoutBuffer = "";
function putStdout(ch) {
  if (ch === 0xA) {
    flushStdout();
  }
  else {
    stdoutBuffer += String.fromCharCode(ch);
  }
}

function flushStdout() {
  if (stdoutBuffer) {
    window.parent.postMessage({ command: "stdout", line: stdoutBuffer }, "*");
    stdoutBuffer = "";
  }
}

let stderrBuffer = "";
function putStderr(ch) {
  if (ch === 0xA) {
    flushStderr();
  }
  else {
    stderrBuffer += String.fromCharCode(ch);
  }
}

function flushStderr() {
  if (stderrBuffer) {
    window.parent.postMessage({ command: "stderr", line: stderrBuffer }, "*");
    stderrBuffer = "";
  }
}
