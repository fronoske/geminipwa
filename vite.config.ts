import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const target = loadEnv(mode, process.cwd(), 'COMFYUI_DEV_URL').COMFYUI_DEV_URL;
  return {
    base: './',
    publicDir: false,
    server: target ? {
      proxy: {
        '^/__comfyui/ws(?:\\?.*)?$': {
          target,
          ws: true,
          changeOrigin: true,
          rewrite: path => path.replace(/^\/__comfyui/, ''),
          bypass(request) {
            const { origin, host } = request.headers;
            if (origin !== `http://${host}` && origin !== `https://${host}`) return false;
          },
          configure(proxy) {
            proxy.on('proxyReqWs', request => request.removeHeader('origin'));
          },
        },
        '^/__comfyui/(?:system_stats|prompt|history/[a-zA-Z0-9-]+|view)(?:\\?.*)?$': {
          target,
          changeOrigin: true,
          rewrite: path => path.replace(/^\/__comfyui/, ''),
          bypass(request) {
            const { origin, host, 'sec-fetch-site': site } = request.headers;
            const expectedMethod = request.url?.split('?')[0] === '/__comfyui/prompt' ? 'POST' : 'GET';
            const sameOrigin = origin === `http://${host}` || origin === `https://${host}`;
            if (request.method !== expectedMethod
              || (site && site !== 'same-origin')
              || (origin && !sameOrigin)
              || (expectedMethod === 'POST' && (!sameOrigin || !request.headers['content-type']?.startsWith('application/json')))) {
              return false;
            }
          },
          configure(proxy) {
            proxy.on('proxyReq', request => request.removeHeader('origin'));
          },
        },
      },
    } : undefined,
  };
});
