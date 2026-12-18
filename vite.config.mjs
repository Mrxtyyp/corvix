import manifest from './package.json' with { type: 'json' }

export default {
  define: { __CORVIX_VERSION__: JSON.stringify(manifest.version) },
}
