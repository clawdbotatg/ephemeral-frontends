// node abis/try.mjs <chainId> <address>   what the model's abi tool answers
import { describe } from "./lookup.mjs";
import { startFork } from "../host/lib.mjs";
const [chain, address] = process.argv.slice(2);
const fork = await startFork(Number(chain));
const t = Date.now();
console.log(await describe(Number(chain), address, fork.pub));
console.error(`${Date.now() - t} ms`);
fork.stop();
process.exit(0);
