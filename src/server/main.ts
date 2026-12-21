import { loadConfig } from "../config/index.js";
import { buildServer } from "./app.js";

/** Standalone API server. The Electron app embeds this same function in its main process. */
export async function startServer(env: NodeJS.ProcessEnv = process.env, port?: number) {
  const config = loadConfig(env, port ? { port } : {});
  const { app, token } = await buildServer({ config, token: env.SANDKASSE_API_TOKEN });
  await app.listen({ host: "127.0.0.1", port: config.port });
  return { app, token, config };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer().then(({ token, config }) => {
    // The token is printed once to stderr for local development only.
    process.stderr.write(`Sandkasse API on http://127.0.0.1:${config.port}\nBearer token: ${token}\n`);
  });
}
