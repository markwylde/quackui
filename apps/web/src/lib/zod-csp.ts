/**
 * Import first, in both entry points (main.tsx and render/main.tsx): the build puts what they share,
 * schemas included, in a chunk that runs before either, and only a module both import lands there.
 * Zod otherwise probes `new Function` as schemas are made, which the Content Security
 * Policy blocks and the browser reports as a violation.
 */
import { config } from "zod";

config({ jitless: true });
