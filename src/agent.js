// Celo Textile FX Agent — receives USD₮, converts to local stablecoin, pays recipient.
// ERC-8004 identity + attribution tag on every tx.

const { ethers } = require("ethers");
const crypto = require("crypto");

const RPC = "https://forno.celo.org";
const CHAIN_ID = 42220n;
const TEXTILE_API = "https://api.textilecredit.com/v2";

const TOKENS = {
  USDT: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
  CNGN: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f",
  IDRX: "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22",
  WARS: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D",
  WBRL: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0",
};

const TEXTILE_REACTOR = "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3";

// EIP-712 types for Textile TakerControl
const TAKER_CONTROL_TYPES = {
  TakerControl: [
    { name: "taker", type: "address" },
    { name: "chainId", type: "uint256" },
    { name: "nonce", type: "bytes32" },
    { name: "issuedAt", type: "uint256" },
  ],
};

class CeloAgent {
  constructor(privateKey, label = "celo-agent") {
    this.provider = new ethers.JsonRpcProvider(RPC);
    this.wallet = new ethers.Wallet(privateKey, this.provider);
    this.label = label;
  }

  async getBalances() {
    const bal = {};
    bal.CELO = await this.provider.getBalance(this.wallet.address);
    for (const [sym, addr] of Object.entries(TOKENS)) {
      const c = new ethers.Contract(
        addr,
        ["function balanceOf(address) view returns (uint256)"],
        this.provider
      );
      bal[sym] = await c.balanceOf(this.wallet.address);
    }
    return bal;
  }

  async signTakerControl() {
    const nonce = ethers.hexlify(crypto.randomBytes(32));
    const issuedAt = BigInt(Date.now());
    const typedData = {
      types: TAKER_CONTROL_TYPES,
      primaryType: "TakerControl",
      domain: {
        name: "TextileControlProof",
        version: "2",
        chainId: Number(CHAIN_ID),
      },
      message: {
        taker: this.wallet.address,
        chainId: CHAIN_ID,
        nonce,
        issuedAt,
      },
    };
    const signature = await this.wallet.signTypedData(typedData.domain, typedData.types, typedData.message);
    return { nonce, issuedAt: issuedAt.toString(), signature };
  }

  async getTextileQuote(sellToken, buyToken, sellAmount) {
    // 1. Get nonce from Textile
    const nonceRes = await fetch(`${TEXTILE_API}/rfq/nonces`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taker: this.wallet.address, chainId: Number(CHAIN_ID) }),
    });
    if (!nonceRes.ok) throw new Error(`nonce failed: ${await nonceRes.text()}`);
    const nonceData = await nonceRes.json();

    // 2. Sign taker control
    const takerProof = await this.signTakerControl();

    // 3. Request firm quote
    const res = await fetch(`${TEXTILE_API}/rfq/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sellToken,
        buyToken,
        sellAmount: sellAmount.toString(),
        wallet: this.wallet.address,
        chainId: Number(CHAIN_ID),
        takerProof,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`quote failed: ${res.status} ${JSON.stringify(data)}`);
    return data;
  }

  async approveForTransfer(tokenAddr, spender, amount) {
    const ERC20 = new ethers.Contract(
      tokenAddr,
      ["function approve(address,uint256) returns (bool)"],
      this.wallet
    );
    const tx = await ERC20.approve(spender, amount);
    await tx.wait();
    return tx;
  }

  attributionTag() {
    return `celo-afob-${this.label}-${Date.now()}`;
  }
}

module.exports = { CeloAgent, TOKENS, TEXTILE_API, TEXTILE_REACTOR, RPC, CHAIN_ID };
