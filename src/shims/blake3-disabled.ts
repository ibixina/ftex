// Disabled optional BLAKE3 browser ESM shim per @siglum/engine Vite guide.
// @siglum/engine falls back to its built-in DJB2 change-detection hash;
// runtime release integrity is verified separately with WebCrypto SHA-256.
throw new Error('BLAKE3 acceleration disabled in this Vite build');
export function hash(): Uint8Array {
  return new Uint8Array(0);
}
