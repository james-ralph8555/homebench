const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const withBundleAnalyzer = require('@next/bundle-analyzer')({
  enabled: process.env.ANALYZE === 'true',
});

/** The commit this is built from. Settings links to it, and anyone can build it and compare the files. */
function readVersion() {
  const git = (...args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const hasChanges = git('status', '--porcelain', '--', ':!*.md') !== '';
    return `${git('rev-parse', 'HEAD')}${hasChanges ? '-changed' : ''}`;
  } catch {
    return 'unknown'; // Not a clone, but a downloaded archive for example
  }
}

/**
 * Webpack numbers modules by their path inside the project. Next.js puts the full path into the
 * names of some, so that the folder of the project would change their numbers, and several files.
 */
class FolderIndependentModuleIds {
  apply(compiler) {
    const folder = encodeURIComponent(compiler.context);
    compiler.hooks.compilation.tap('FolderIndependentModuleIds', (compilation) => {
      compilation.hooks.beforeModuleIds.tap('FolderIndependentModuleIds', (modules) => {
        for (const module of modules) {
          const name = module.identifier();
          if (!name.includes(folder)) continue;
          const hash = createHash('sha256').update(name.replaceAll(folder, '').replaceAll(compiler.context, ''));
          compilation.chunkGraph.setModuleId(module, hash.digest().readUInt32BE());
        }
      });
    });
  }
}

const version = readVersion();

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'export',
  trailingSlash: true,
  // Enable image optimization when not exporting
  images: {
    unoptimized: true,
  },
  // Enable compression and optimizations
  compress: true,
  poweredByHeader: false,
  generateEtags: false,
  // Random by default. The same commit should give the same files.
  generateBuildId: () => version,
  env: { VERSION: version },
  // Headers have to be set by the host, since this is a static export. See infra/ for
  // the DuckDB files, which need compression and `Cache-Control: immutable`.
  experimental: {
    // Enable package import optimizations for better tree-shaking
    optimizePackageImports: ['@uiw/react-codemirror', 'ag-grid-community', 'apache-arrow'],
    // Enable runtime optimizations
    optimizeServerReact: true,
  },
  webpack: (config, { dev, isServer }) => {
    // Enable WASM support with proper MIME types and compression
    config.module.rules.push({
      test: /\.wasm$/,
      type: 'webassembly/async',
    });

    // Ignore Node.js specific modules
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      path: false,
      crypto: false,
    };

    if (!dev && !isServer) config.plugins.push(new FolderIndependentModuleIds());

    // Rely on Next.js 15 defaults for optimization and chunking per REFACTOR.md

    return config;
  },
};

module.exports = withBundleAnalyzer(nextConfig);
