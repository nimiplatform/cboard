const NodePolyfillPlugin = require('node-polyfill-webpack-plugin');

module.exports = {
  webpack: {
    plugins: [new NodePolyfillPlugin({ excludeAliases: ['console'] })],
    configure: (webpackConfig, { env, paths }) => {
      const isCordovaDebug = process.argv.includes('--cordova-debug');
      if (isCordovaDebug) {
        webpackConfig.mode = 'development';
        webpackConfig.optimization = { minimize: false };
        console.log('Cordova debug mode enabled');
      }

      webpackConfig.ignoreWarnings = [
        function ignoreSourcemapsloaderWarnings(warning) {
          return (
            warning.module?.resource.includes('node_modules') &&
            warning.details?.includes('source-map-loader')
          );
        }
      ];

      return webpackConfig;
    }
  },
  jest: {
    configure: {
      setupFiles: ['<rootDir>/src/setupPolyfills.js'],
      moduleNameMapper: {
        // pnpm keeps CRA's CSS proxy under react-scripts. Jest 27 also needs
        // Node to resolve the SDK's package export.
        '^.+\\.module\\.(css|sass|scss)$': require.resolve(
          'identity-obj-proxy',
          {
            paths: [require.resolve('react-scripts/package.json')]
          }
        ),
        '^@nimiplatform/sdk/app$': require.resolve('@nimiplatform/sdk/app')
      }
    }
  }
};
