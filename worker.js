/*
 * Browser-side Java compiler worker for H5P.JavaQuestion.
 * Uses the TeaVM playground compiler WASM, but keeps H5P-specific support for
 * configurable source file and main class names.
 */

let compiler = null;
let busy = false;

(async function initialize() {
  try {
    const teavmSupport = await import(resolveTeaVmAssetUrl("compiler.wasm-runtime.js"));
    const teavm = await teavmSupport.load(resolveTeaVmAssetUrl("compiler.wasm"), {
      stackDeobfuscator: {
        enabled: false
      }
    });
    compiler = teavm.exports.createCompiler();
    self.postMessage({ command: "initialized" });
  }
  catch (error) {
    self.postMessage({
      command: "error",
      text: error?.message || String(error)
    });
  }
})();

function resolveTeaVmAssetUrl(fileName) {
  return new URL(fileName, getTeaVmAssetBaseUrl()).href;
}

function getTeaVmAssetBaseUrl() {
  return self.__H5P_TEAVM_ASSET_BASE_URL || self.location.href;
}

self.addEventListener("message", async (event) => {
  const request = event.data || {};

  if (busy) {
    postError(request, "TeaVM compiler worker is busy.");
    return;
  }

  busy = true;
  try {
    if (request.command === "load-classlib") {
      await loadClasslib(request);
      self.postMessage({ id: request.id, command: "ok" });
    }
    else if (request.command === "compile") {
      await compile(request);
    }
  }
  catch (error) {
    postError(request, error?.message || String(error));
  }
  finally {
    busy = false;
  }
});

async function loadClasslib(request) {
  const [sdk, runtime] = await Promise.all([
    downloadBytes(request.url),
    downloadBytes(request.runtimeUrl)
  ]);

  compiler.setSdk(sdk);
  compiler.setTeaVMClasslib(runtime);
}

async function compile(request) {
  compiler.clearSourceFiles();
  compiler.clearOutputFiles();

  const sources = getSourceFiles(request);
  const compileSources = getCompilerInputSources(request, sources);
  self.postMessage({
    id: request.id,
    command: "phase",
    phase: `Compiling ${sources.length} Java source file(s) as ${compileSources.length} TeaVM compiler input(s): ${sources.map((source) => source.fileName).join(", ")}`
  });
  for (const source of compileSources) {
    compiler.addSourceFile(source.fileName, source.text);
  }

  const diagnostics = [];
  const javacRegistration = compiler.onDiagnostic((diagnostic) => {
    diagnostics.push(diagnostic);
    self.postMessage(toDiagnosticMessage(request, "compiler-diagnostic", diagnostic));
  });
  const javaOk = compiler.compile();
  javacRegistration.destroy();

  let selectedMainClass = "";
  if (javaOk) {
    selectedMainClass = chooseMainClass(request, compiler.detectMainClasses());
  }

  let teavmOk = false;
  if (javaOk && selectedMainClass) {
    const teavmRegistration = compiler.onDiagnostic((diagnostic) => {
      diagnostics.push(diagnostic);
      self.postMessage(toDiagnosticMessage(request, "diagnostic", diagnostic));
    });
    teavmOk = compiler.generateWebAssembly({
      outputName: "app",
      mainClass: selectedMainClass
    });
    teavmRegistration.destroy();
  }

  if (javaOk && selectedMainClass && teavmOk) {
    self.postMessage({
      id: request.id,
      command: "compilation-complete",
      status: "successful",
      script: compiler.getWebAssemblyOutputFile("app.wasm")
    });
    return;
  }

  if (javaOk && !selectedMainClass) {
    self.postMessage({
      id: request.id,
      command: "diagnostic",
      severity: "error",
      fileName: request.sourceFileName || "Main.java",
      lineNumber: 0,
      columnNumber: 0,
      message: "Main method not found or ambiguous"
    });
  }

  self.postMessage({
    id: request.id,
    command: "compilation-complete",
    status: "errors"
  });
}

function getCompilerInputSources(request, sources) {
  if (sources.length <= 1) {
    return sources;
  }

  const entryFileName = normalizeSourceFileName(request.sourceFileName || `${request.mainClassName || "Main"}.java`, 0);
  const entrySource = sources.find((source) => source.fileName === entryFileName) || sources[0];
  const additionalSources = sources.filter((source) => source !== entrySource);

  return [
    {
      fileName: entrySource.fileName,
      text: [
        entrySource.text,
        ...additionalSources.map((source) => stripPublicTopLevelDeclaration(source.text))
      ].join("\n\n")
    }
  ];
}

function stripPublicTopLevelDeclaration(sourceText) {
  return String(sourceText || "").replace(
    /\bpublic\s+(?=(?:final\s+|abstract\s+|sealed\s+|non-sealed\s+)*?(?:class|interface|enum|record)\b)/g,
    ""
  );
}

function getSourceFiles(request) {
  if (Array.isArray(request.sources) && request.sources.length > 0) {
    return request.sources
      .map((source, index) => ({
        fileName: normalizeSourceFileName(source.fileName, index),
        text: String(source.text || "")
      }))
      .filter((source) => source.fileName && source.text.trim());
  }

  return [
    {
      fileName: normalizeSourceFileName(request.sourceFileName || "Main.java", 0),
      text: String(request.text || "")
    }
  ];
}

function normalizeSourceFileName(fileName, index) {
  const name = String(fileName || "").trim();
  if (!name) {
    return index === 0 ? "Main.java" : `Source${index + 1}.java`;
  }

  return name.endsWith(".java") ? name : `${name}.java`;
}

function chooseMainClass(request, candidatesLike) {
  const candidates = Array.from(candidatesLike || []).map(normalizeMainClass);
  const requested = normalizeMainClass(request.mainClassName || "");

  if (requested && candidates.includes(requested)) {
    return requested;
  }

  return candidates.length === 1 ? candidates[0] : "";
}

function normalizeMainClass(value) {
  return String(value || "").replace(/\//g, ".").trim();
}

function toDiagnosticMessage(request, command, diagnostic) {
  return {
    id: request.id,
    command,
    severity: diagnostic.severity || "error",
    fileName: diagnostic.fileName || request.sourceFileName || "Main.java",
    lineNumber: diagnostic.lineNumber || 0,
    columnNumber: diagnostic.columnNumber || 0,
    message: diagnostic.message || diagnostic.text || "Compilation diagnostic"
  };
}

async function downloadBytes(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not download TeaVM asset ${url}: ${response.status}`);
  }
  return new Int8Array(await response.arrayBuffer());
}

function postError(request, text) {
  self.postMessage({
    id: request.id,
    command: "error",
    text
  });
}
