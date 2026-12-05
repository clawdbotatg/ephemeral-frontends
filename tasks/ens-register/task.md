Get a .eth name for the wallet, on Ethereum.

A box for the name. Say if it is free or taken, and what one year costs. Registering takes two signatures with a
wait between them: first "Start" (reserves it), then, when ENS allows, "Finish" (pays, registers for one year, points
the name at the wallet, and makes it the wallet's primary name). Show a progress bar during the wait. Show the
wallet's primary name.

Test names:
- `name`: the name input, without ".eth"
- `status`: says "available" or "taken"
- `price`: one year's price in USDC
- `start`: the first signature
- `finish`: the second signature; off until the wait is over
- `primary`: the wallet's primary name ("alice.eth"), empty or "none" when it has none
- `result`: where it says it worked, or the error
