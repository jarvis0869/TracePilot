import { startFixtureServer } from "./index.js";

const port = Number(process.env.FIXTURES_PORT ?? 4173);
const host = process.env.FIXTURES_HOST ?? "127.0.0.1";
const s = await startFixtureServer({ port, host });
console.log(`TracePilot fixtures listening on ${s.url}`);
console.log(`Try: ${s.url}/search?fault=id-mutation,text-change&seed=7`);
