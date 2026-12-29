// Monitor de preço de skin CS2 em várias plataformas.
// Sem dependências: precisa só de Node 22+.
import fs from "node:fs";

const CFG = {
  // Item monitorado
  baseName: "★ Butterfly Knife | Gamma Doppler (Factory New)",
  phase: process.env.PHASE || "Phase 4",
  // CSFloat: def_index da Butterfly = 515, paint_index Gamma Doppler Phase 4 = 572
  csfloat: { defIndex: 515, paintIndex: { "Phase 1": 569, "Phase 2": 570, "Phase 3": 571, "Phase 4": 572 }[process.env.PHASE || "Phase 4"] },

  targetBRL: Number(process.env.TARGET_BRL || 6500),
  // "Próximo" = até X% acima do alvo (padrão 5% -> R$ 6.825)
  marginPct: Number(process.env.MARGIN_PCT || 5),
  // Só re-avisa se o preço cair pelo menos isso desde o último aviso
  realertDropBRL: Number(process.env.REALERT_DROP_BRL || 100),
  // Fontes que não separam fase (Steam, Market.CSGO) não disparam alerta por padrão
  alertOnAnyPhase: process.env.ALERT_ANY_PHASE === "true",

  stateFile: `state-${(process.env.PHASE || "Phase 4").replace(" ", "")}.json`,
};

const phaseName = CFG.baseName.replace(" (", ` ${CFG.phase} (`); // ★ Butterfly Knife | Gamma Doppler Phase 3 (Factory New)
const UA = { "User-Agent": "Mozilla/5.0 (skin-price-monitor)" };

async function getJSON(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

let usdBrl;
async function usdToBrl(usd) {
  if (!usdBrl) usdBrl = (await getJSON("https://open.er-api.com/v6/latest/USD")).rates.BRL;
  return usd * usdBrl;
}

// Cada fonte retorna { price (BRL), exactPhase (bool), url, note? } ou null
const sources = {
  async "Lis-Skins"() {
    const data = await getJSON("https://lis-skins.com/market_export_json/csgo.json");
    const it = data.find((i) => i.name === phaseName);
    if (!it || !it.count) return null;
    return { price: await usdToBrl(it.price), exactPhase: true, url: it.url, note: `${it.count} anúncios` };
  },

  async Skinport() {
    const data = await getJSON("https://api.skinport.com/v1/items?app_id=730&currency=BRL", {
      headers: { "Accept-Encoding": "br" },
    });
    const exact = data.find((i) => i.market_hash_name === phaseName);
    if (exact && exact.min_price != null)
      return { price: exact.min_price, exactPhase: true, url: exact.market_page, note: `${exact.quantity} anúncios` };
    // A Skinport não separa fase: checa só uma vez (na passada da Phase 1) e avisa qualquer fase
    if (CFG.phase !== "Phase 1") return { skip: "Skinport checada na passada da Phase 1" };
    const it = data.find((i) => i.market_hash_name === CFG.baseName);
    if (!it || it.min_price == null) return null;
    return { price: it.min_price, exactPhase: true, anyPhase: true, url: it.market_page, note: `${it.quantity} anúncios, fase não informada: confira no link` };
  },

  async CSFloat() {
    const key = process.env.CSFLOAT_API_KEY;
    if (!key) return { skip: "sem CSFLOAT_API_KEY" };
    const { defIndex, paintIndex } = CFG.csfloat;
    const url = `https://csfloat.com/api/v1/listings?def_index=${defIndex}&paint_index=${paintIndex}&max_float=0.07&category=1&sort_by=lowest_price&type=buy_now&limit=1`;
    const res = await getJSON(url, { headers: { Authorization: key } });
    const it = (res.data || res)[0];
    if (!it) return null;
    return {
      price: await usdToBrl(it.price / 100),
      exactPhase: true,
      url: `https://csfloat.com/item/${it.id}`,
      note: `float ${it.item?.float_value?.toFixed(5)}`,
    };
  },

  async "Market.CSGO"() {
    const data = await getJSON("https://market.csgo.com/api/v2/prices/USD.json");
    const it = data.items.find((i) => i.market_hash_name === CFG.baseName);
    if (!it) return null;
    return {
      price: await usdToBrl(Number(it.price)),
      exactPhase: false,
      url: `https://market.csgo.com/en/?search=${encodeURIComponent(CFG.baseName)}`,
    };
  },

  async Steam() {
    const data = await getJSON(
      `https://steamcommunity.com/market/priceoverview/?appid=730&currency=7&market_hash_name=${encodeURIComponent(CFG.baseName)}`
    );
    if (!data.lowest_price) return null;
    const price = Number(data.lowest_price.replace(/[^\d,]/g, "").replace(",", "."));
    return {
      price,
      exactPhase: false,
      url: `https://steamcommunity.com/market/listings/730/${encodeURIComponent(CFG.baseName)}`,
    };
  },
};

const brl = (v) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

async function notify(title, body, clickUrl) {
  const sent = [];
  if (process.env.NTFY_TOPIC) {
    // ntfy usa headers HTTP, que só aceitam ASCII no título
    const asciiTitle = title.normalize("NFD").replace(/[^\x20-\x7E]/g, "");
    await fetch(`https://ntfy.sh/${process.env.NTFY_TOPIC}`, {
      method: "POST",
      body,
      headers: { Title: asciiTitle, Priority: "high", Tags: "moneybag", ...(clickUrl ? { Click: clickUrl } : {}) },
    });
    sent.push("ntfy");
  }
  if (process.env.ZAPI_INSTANCE_ID && process.env.ZAPI_TOKEN && process.env.WHATSAPP_PHONE) {
    const r = await fetch(
      `https://api.z-api.io/instances/${process.env.ZAPI_INSTANCE_ID}/token/${process.env.ZAPI_TOKEN}/send-text`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.ZAPI_CLIENT_TOKEN ? { "Client-Token": process.env.ZAPI_CLIENT_TOKEN } : {}),
        },
        body: JSON.stringify({ phone: process.env.WHATSAPP_PHONE, message: `*${title}*\n\n${body}` }),
      }
    );
    if (r.ok) sent.push("whatsapp");
    else console.log(`WhatsApp: erro HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  }
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
    await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: `${title}\n\n${body}` }),
    });
    sent.push("telegram");
  }
  if (process.env.DISCORD_WEBHOOK_URL) {
    await fetch(process.env.DISCORD_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: `**${title}**\n${body}` }),
    });
    sent.push("discord");
  }
  return sent;
}

async function main() {
  if (process.env.TEST_NOTIFY === "true") {
    const via = await notify("Monitor de skin ligado", "Vou te avisar aqui quando a Butterfly Gamma Doppler FN aparecer por até R$ 6.825 (alvo R$ 6.500) na Skinport ou na Lis-Skins.");
    console.log("Teste enviado via", via.join(", "));
    return;
  }
  const limit = CFG.targetBRL * (1 + CFG.marginPct / 100);
  console.log(`Item: ${phaseName}`);
  console.log(`Alvo: ${brl(CFG.targetBRL)} | avisa abaixo de ${brl(limit)}\n`);

  const results = [];
  for (const [name, fn] of Object.entries(sources)) {
    try {
      const r = await fn();
      if (!r) console.log(`- ${name}: sem anúncios`);
      else if (r.skip) console.log(`- ${name}: pulado (${r.skip})`);
      else {
        results.push({ name, ...r });
        console.log(
          `- ${name}: ${brl(r.price)}${r.exactPhase ? "" : " (qualquer fase)"}${r.note ? ` · ${r.note}` : ""}`
        );
      }
    } catch (e) {
      console.log(`- ${name}: erro (${e.message})`);
    }
  }

  const eligible = results
    .filter((r) => r.exactPhase || CFG.alertOnAnyPhase)
    .sort((a, b) => a.price - b.price);
  const best = eligible[0];
  if (!best) {
    console.log("\nNenhuma fonte com preço da fase certa.");
    return;
  }
  console.log(`\nMenor preço (${CFG.phase}): ${brl(best.price)} em ${best.name}`);

  const state = fs.existsSync(CFG.stateFile) ? JSON.parse(fs.readFileSync(CFG.stateFile, "utf8")) : {};

  if (best.price <= limit) {
    const last = state.lastAlertPrice;
    if (last && best.price > last - CFG.realertDropBRL) {
      console.log(`Já avisado a ${brl(last)}; sem novo aviso.`);
    } else {
      const hits = eligible.filter((r) => r.price <= limit);
      const body =
        hits.map((r) => `${r.name}: ${brl(r.price)}${r.note ? ` (${r.note})` : ""}\n${r.url}`).join("\n\n") +
        `\n\nAlvo: ${brl(CFG.targetBRL)}`;
      const title = `Butterfly Gamma Doppler ${best.anyPhase ? "(fase a conferir)" : CFG.phase} a ${brl(best.price)} em ${best.name}!`;
      const via = await notify(title, body, best.url);
      console.log(via.length ? `Aviso enviado via ${via.join(", ")}` : "ALERTA (nenhum canal configurado)");
      state.lastAlertPrice = best.price;
      state.lastAlertAt = new Date().toISOString();
    }
  } else if (state.lastAlertPrice && best.price > limit) {
    // Preço voltou a subir: zera para avisar de novo na próxima queda
    delete state.lastAlertPrice;
  }

  // Só grava quando o estado de alerta muda (evita commit a cada execução)
  fs.writeFileSync(CFG.stateFile, JSON.stringify(state, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
