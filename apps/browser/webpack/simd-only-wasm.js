// Modern Chromium (134+) always supports WebAssembly SIMD; skip the MVP fallback bundle.
export async function importSdkWasm() {
  return import("@bitwarden/sdk-internal/bitwarden_wasm_internal_bg.wasm");
}
