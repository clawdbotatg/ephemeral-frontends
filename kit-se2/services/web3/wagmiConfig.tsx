import { safeProvider } from "./safe";
import { createConfig, custom } from "wagmi";
import { base, mainnet } from "wagmi/chains";
import { safe } from "wagmi/connectors";

// Scaffold-ETH 2, changed for the test wallet: the only wallet is the Safe that frames the app,
// and every read goes to it. No public RPCs.
const viaHost = custom({
  async request({ method, params }) {
    const p = await safeProvider();
    return p.request({ method, params: params as unknown[] });
  },
});

export const enabledChains = [mainnet, base] as const;

export const wagmiConfig = createConfig({
  chains: enabledChains,
  connectors: [safe({ shimDisconnect: false, unstable_getInfoTimeout: 5000 })],
  ssr: true,
  transports: { [mainnet.id]: viaHost, [base.id]: viaHost },
  multiInjectedProviderDiscovery: false,
});
