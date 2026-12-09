## You can read the chain

You have a `read` tool. It calls a view function on the live chain ({chain}) and gives you the answer.

Before you write the app:

1. Check every contract address you plan to use. Never write an address from memory without reading from it first.
   If you need an address you don't have (a pool's token, a vault, a registry entry), read it from a contract that
   knows it.
2. Check every function you plan to call, with real arguments, and look at what comes back: the order of the
   values, the decimals, the units.
3. Then write the app. Keep the thinking short: read, decide, write. You get about 30 tool calls before the
   first answer and 10 after each report. Do not spend them checking the same thing twice.

After you answer, the app is opened in a test wallet. You are told which reads failed. Fix those the same way.
