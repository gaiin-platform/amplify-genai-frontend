const { i18n } = require('./next-i18next.config');

/** @type {import('next').NextConfig} */
const nextConfig = {
  i18n,
  reactStrictMode: true,
  output: "standalone",
  transpilePackages: ['react-syntax-highlighter', 'refractor'],

  // Strip console.log/info/debug from production bundles; keep error/warn so real
  // problems stay visible. Dev builds are unchanged.
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false,
  },

  // Lower webpack's memory use in dev; the docs editors are large bundles.
  experimental: {
    webpackMemoryOptimizations: true,
  },

  webpack(config, { isServer, dev }) {
    config.experiments = {
      asyncWebAssembly: true,
      layers: true,
    };

    // The docs editors (docx/xlsx/pptx) use top-level await. Every browser we support
    // runs async/await, so tell webpack that and drop its "target environment" warning.
    config.output.environment = { ...config.output.environment, asyncFunction: true };

    // Force react-syntax-highlighter to use CommonJS prism-light version
    // refractor 3.x has core.js at root, not in lib/
    config.resolve.alias = {
      ...config.resolve.alias,
      'react-syntax-highlighter$': 'react-syntax-highlighter/dist/cjs/prism-light.js',
      'refractor/core.js': 'refractor/core.js',
      'refractor/core': 'refractor/core.js',
    };

    // Docs editor: the Word editor only ever runs in the browser (DocEditor is loaded
    // with next/dynamic + ssr:false), but webpack still bundled its ~12 MB engine into
    // the server build, which pushed the dev server over its memory limit.
    // Marking it external skips compiling it for the server; it is never required there.
    if (isServer) {
      config.externals = [
        ...(Array.isArray(config.externals) ? config.externals : config.externals ? [config.externals] : []),
        ({ request }, callback) =>
          request && /^@(docx|xlsx|pptx)-editor\.dev\//.test(request)
            ? callback(null, `commonjs ${request}`)
            : callback(),
      ];
    }

    // Add custom resolver plugin to handle refractor language imports
    config.resolve.plugins = config.resolve.plugins || [];
    config.resolve.plugins.push({
      apply: (resolver) => {
        const target = resolver.ensureHook('resolve');
        resolver.getHook('resolve').tapAsync('RefractorLangResolver', (request, resolveContext, callback) => {
          // Handle refractor language imports like refractor/lang/javascript
          if (request.request && request.request.match(/^refractor\/[^/]+$/)) {
            const lang = request.request.replace('refractor/', '');
            const newRequest = {
              ...request,
              request: `refractor/lang/${lang}.js`,
            };
            return resolver.doResolve(target, newRequest, `Rewriting refractor/${lang} to refractor/lang/${lang}.js`, resolveContext, callback);
          }
          callback();
        });
      },
    });

    return config;
  },
};

// if (
//     process.env.LD_LIBRARY_PATH == null ||
//     !process.env.LD_LIBRARY_PATH.includes(
//         `${process.env.PWD}/node_modules/canvas/build/Release:`,
//     )
// ) {
//   process.env.LD_LIBRARY_PATH = `${
//       process.env.PWD
//   }/node_modules/canvas/build/Release:${process.env.LD_LIBRARY_PATH || ''}`;
// }

module.exports = nextConfig;
