// Montra launch helpers shared by /launch and the fork test. ethers v6 is passed in.
export const REGISTRY = "0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7";
export const BUILDER_CODE = "velum";
export const HOLDERS = "0x0000000000000000000000000000000000000001";
export const TIERS = [1, 2, 3, 5, 10];
export const WINDOWS = [0, 5, 10, 30, 60, 300, 900, 1800];
export const configIdFor = (tierIdx, windowIdx) => windowIdx * TIERS.length + tierIdx;

export const REGISTRY_ABI = ["function get(bytes32 key) view returns (address)"];
export const FACTORY_ABI = [
  "function launchEnabled() view returns (bool)",
  "function launchFee() view returns (uint256)",
  "function getConfig(uint256 id) view returns (tuple(uint256 moduleSetId,address quote,uint256 baseSupply,int24 tickSpacing,int24 startTick,uint24 graduationTicks,uint24 lpLineTicks,uint24 totalFeePips,uint24 totalFeeMinPips,uint24 protocolFeePips,uint24 lpFeePips,uint24 earlyBuyFeeStartPips,uint32 earlyBuyFeeWindow,address liquidityPolicy,bool liquiditySealed,uint32 streamDuration,uint16 pushBountyBps,uint128 pushFloor,bool enabled,bool exists) cfg)",
  "function predictTokenAddress(address sender, bytes32 salt, uint256 configId) view returns (address)",
  "function launch(tuple(string name,string symbol,string metadataURI,tuple(string logo,string description,tuple(string telegram,string twitter,string discord,string website,string extra) socials) profile,uint256 configId,uint256 supply,bytes32 salt,address[] feeRecipients,uint16[] feeShares,uint256 firstBuyAmount,uint256 firstBuyMinOut,tuple(uint256 deadline,uint8 v,bytes32 r,bytes32 s) permit) p) payable returns (address token, bytes32 poolId)",
  "event TokenLaunched(address indexed token,address indexed creator,bytes32 indexed poolId,uint256 configId,address quote,bool quoteIsCurrency0,uint256 supply,int24 startTick,address feeRecipient,bool feeLocked,uint256 firstBuyIn,uint256 firstBuyOut)",
];

// ERC-8021 suffix: code bytes, code length, schema 0, then the 16-byte marker.
export function builderSuffix(code = BUILDER_CODE) {
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(code)) throw new Error("bad builder code");
  const hex = [...code].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return hex + code.length.toString(16).padStart(2, "0") + "00" + "8021".repeat(8);
}

export function launchParams(ethers, f) {
  const z = ethers.ZeroHash;
  return {
    name: f.name, symbol: f.symbol, metadataURI: f.metadataURI || "",
    profile: { logo: f.logo || "", description: f.description || "", socials: { telegram: f.telegram || "", twitter: f.twitter || "", discord: "", website: f.website || "", extra: "" } },
    configId: BigInt(f.configId), supply: 0n, salt: f.salt,
    feeRecipients: f.feeTo ? [f.feeTo] : [], feeShares: f.feeTo ? [10000] : [],
    firstBuyAmount: f.firstBuy || 0n, firstBuyMinOut: 0n,
    permit: { deadline: 0n, v: 0, r: z, s: z },
  };
}

export function launchTx(ethers, factory, params, launchFee) {
  const data = new ethers.Interface(FACTORY_ABI).encodeFunctionData("launch", [params]) + builderSuffix();
  return { to: factory, data, value: launchFee + params.firstBuyAmount };
}

export function parseLaunched(ethers, logs, factory) {
  const i = new ethers.Interface(FACTORY_ABI);
  for (const l of logs) {
    if (l.address.toLowerCase() !== factory.toLowerCase()) continue;
    try { const e = i.parseLog(l); if (e?.name === "TokenLaunched") return e.args; } catch {}
  }
  return null;
}
