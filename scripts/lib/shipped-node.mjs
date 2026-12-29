/** The exact Node the host ships with. The major must match .nvmrc. */
export const NODE_PIN = '22.23.2';
/** sha256 of each nodejs.org archive of NODE_PIN, recorded here and never read at build time. */
export const NODE_SHA256 = {
  'darwin-arm64': '61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6',
  'linux-x64': 'b294a556e639d64338823920e5866c21c02741742d2e1529ee1a225c1ec9252a',
  'linux-arm64': '013b59cfd2819703a6f4a14ab891fc46fc2a4e3f5bcd92de3fb4929b43e35b30',
};
