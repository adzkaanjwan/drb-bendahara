const KEY = "drb_finance_state_v2";
const cfg = window.DRB_CONFIG || {};
const online = !!(cfg.url && cfg.anonKey);
const sb = online && window.supabase ? window.supabase.createClient(cfg.url, cfg.anonKey) : null;
let state = { posts: [], transactions: [], locked: false };
let role = online ? "viewer" : "admin"; // tidak pernah disimpan/diimpor
let charts = [];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rb = (n) => `${Number(n || 0).toLocaleString("id-ID")}rb`;
const today = () => new Date().toLocaleDateString("sv-SE"); // tanggal lokal (WIB)
const sum = (a, f) => a.reduce((t, x) => t + Number(f(x) || 0), 0);
const canEdit = () => role !== "viewer" && !state.locked;
const canDelete = () => role === "admin" && !state.locked;
const debt = (t) => (t.payer && !t.repaid ? t.cashOut : 0);

function normalize(d) {
  if (!d || !Array.isArray(d.posts) || !Array.isArray(d.transactions)) throw new Error("Format data tidak dikenali.");
  const num = (v) => { const n = Number(v || 0); if (!Number.isFinite(n) || n < 0) throw new Error("Ada nominal tidak valid."); return n; };
  const date = (v) => { if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("Ada tanggal tidak valid."); return v || ""; };
  const posts = d.posts.map((p) => ({ id: String(p.id), name: String(p.name).trim(), source: String(p.source), estimate: num(p.estimate) }));
  if (new Set(posts.map((p) => p.name.toLowerCase())).size !== posts.length) throw new Error("Ada nama pos kembar.");
  const transactions = d.transactions.map((t) => {
    const old = t.status === "Talangan (Belum Kembali)";
    if (!posts.some((p) => p.name === t.pos)) throw new Error("Ada transaksi dengan pos yang tidak ada.");
    return { id: String(t.id), date: date(t.date), pos: t.pos, desc: String(t.desc || ""), cashIn: num(t.cashIn), cashOut: num(t.cashOut),
      status: t.status === "Nota Valid" ? "Nota Valid" : "Menunggu Nota", ref: String(t.ref || ""),
      payer: String(t.payer || (old ? "(belum diisi)" : "")), repaid: date(t.repaid), proof: String(t.proof || "") };
  });
  return { posts, transactions, locked: !!d.locked };
}

// ---------- penyimpanan ----------
const check = ({ data, error }) => { if (error) throw error; return data; };
const toDb = {
  rab_posts: (p) => ({ id: p.id, name: p.name, source: p.source, estimate_rb: p.estimate }),
  transactions: (t) => ({ id: t.id, tx_date: t.date, pos_name: t.pos, description: t.desc, cash_in_rb: t.cashIn, cash_out_rb: t.cashOut,
    proof_status: t.status, nota_ref: t.ref, payer: t.payer || null, repaid_date: t.repaid || null, proof_path: t.proof || null })
};
async function load() {
  if (online) {
    role = "viewer"; state = { posts: [], transactions: [], locked: false };
    if (!sb) throw new Error("Library Supabase gagal dimuat.");
    const user = check(await sb.auth.getSession()).session?.user;
    if (!user) return render();
    role = check(await sb.from("profiles").select("role").eq("id", user.id).single()).role;
    const [p, t, s] = (await Promise.all([sb.from("rab_posts").select("*").order("name"),
      sb.from("transactions").select("*").order("tx_date"), sb.from("app_settings").select("locked").single()])).map(check);
    state = normalize({ locked: s.locked,
      posts: p.map((x) => ({ id: x.id, name: x.name, source: x.source, estimate: x.estimate_rb })),
      transactions: t.map((x) => ({ id: x.id, date: x.tx_date, pos: x.pos_name, desc: x.description, cashIn: x.cash_in_rb, cashOut: x.cash_out_rb,
        status: x.proof_status, ref: x.nota_ref, payer: x.payer, repaid: x.repaid_date, proof: x.proof_path })) });
  } else {
    const raw = localStorage.getItem(KEY) || localStorage.getItem("drb_finance_state_v1");
    if (raw) state = normalize(JSON.parse(raw));
  }
  render();
}
const persist = () => localStorage.setItem(KEY, JSON.stringify(state));
async function save(table, row) {
  if (online) { check(await sb.from(table).upsert(toDb[table](row))); return load(); }
  const list = table === "rab_posts" ? state.posts : state.transactions;
  const i = list.findIndex((x) => x.id === row.id);
  if (table === "rab_posts" && i >= 0) state.transactions.forEach((t) => { if (t.pos === list[i].name) t.pos = row.name; });
  i < 0 ? list.push(row) : (list[i] = row);
  persist(); render();
}
async function remove(table, id) {
  if (online) { check(await sb.from(table).delete().eq("id", id)); return load(); }
  const k = table === "rab_posts" ? "posts" : "transactions";
  state[k] = state[k].filter((x) => x.id !== id);
  persist(); render();
}
const guard = (fn) => async (e) => { try { await fn(e); } catch (err) { alert("Gagal: " + err.message); } };

// ---------- tampilan ----------
function summary() {
  return state.posts.map((p) => {
    const tx = state.transactions.filter((t) => t.pos === p.name);
    const valid = sum(tx.filter((t) => t.status === "Nota Valid"), (t) => t.cashOut);
    const out = sum(tx, (t) => t.cashOut), pending = out - valid, ratio = p.estimate ? out / p.estimate : out ? 1.01 : 0;
    const status = out > p.estimate ? "Over Budget" : ratio >= 0.85 ? "Kritis (>=85%)" : pending || sum(tx, debt) ? "Ada Pending/Talangan" : "Aman";
    return { ...p, valid, pending, out, ratio, diff: p.estimate - out, status };
  });
}
function ledger() { // talangan baru mengurangi kas saat diganti
  const rows = [];
  state.transactions.forEach((t) => {
    rows.push({ t, date: t.date, desc: t.desc + (t.payer ? ` (ditalangi ${t.payer})` : ""), in: t.cashIn, out: t.payer ? 0 : t.cashOut });
    if (t.payer && t.repaid) rows.push({ t, date: t.repaid, desc: `Penggantian talangan ke ${t.payer}: ${t.desc}`, in: 0, out: t.cashOut, virtual: true });
  });
  let bal = 0;
  return rows.sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({ ...r, bal: (bal += r.in - r.out) }));
}
const btn = (act, id, label) => `<button data-act="${act}" data-id="${esc(id)}" class="px-2 py-1 rounded border border-slate-300 text-xs">${label}</button>`;
const td = (v, right) => `<td class="py-2 px-3 ${right ? "text-right" : ""}">${v}</td>`;
const empty = (n) => `<tr><td colspan="${n}" class="py-6 text-center text-slate-400">${online && role === "viewer" && !state.posts.length ? "Login untuk melihat data." : "Belum ada data."}</td></tr>`;

function render() {
  const s = summary(), rows = ledger(), tx = state.transactions;
  const budget = sum(s, (p) => p.estimate), income = sum(tx, (t) => t.cashIn), out = sum(tx, (t) => t.cashOut);
  const owed = sum(tx, debt), waiting = sum(tx.filter((t) => t.status !== "Nota Valid"), (t) => t.cashOut);
  const bal = rows.length ? rows[rows.length - 1].bal : 0, validPct = out ? Math.round(((out - waiting) / out) * 100) : 100;
  $("kpiRab").textContent = rb(budget); $("kpiMasuk").textContent = rb(income); $("kpiRealisasi").textContent = rb(out);
  $("kpiPending").textContent = rb(owed); $("kpiSerapan").textContent = `${budget ? ((out / budget) * 100).toFixed(1) : 0}%`;
  $("roleBadge").textContent = `${online ? "Online" : "Lokal"}: ${role}${state.locked ? " • TERKUNCI" : ""}`;
  $("btnAuthModal").hidden = !online;
  document.querySelectorAll(".editor-only").forEach((el) => el.classList.toggle("hidden", !canEdit()));

  const over = s.filter((p) => p.diff < 0).map((p) => `${p.name} (${rb(-p.diff)})`);
  const msg = [over.length && `Over budget: ${over.join(", ")}.`, owed && `Utang talangan ${rb(owed)}.`,
    waiting && `Menunggu nota ${rb(waiting)}.`, bal < 0 && `Saldo kas minus ${rb(bal)}, periksa catatan.`].filter(Boolean);
  $("alertBanner").textContent = msg.join(" ");
  $("alertBanner").className = msg.length ? "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm" : "hidden";

  const q = $("rabSearch").value.toLowerCase(), st = $("rabStatusFilter").value;
  $("rabTableBody").innerHTML = s.filter((p) => (p.name + p.source).toLowerCase().includes(q) && (st === "ALL" || p.status === st))
    .map((p) => `<tr class="cursor-pointer hover:bg-slate-50" data-act="detail" data-id="${esc(p.name)}">${td(esc(p.name))}${td(esc(p.source))}${[p.estimate, p.valid, p.pending, p.out, p.diff].map((v) => td(rb(v), 1)).join("")}${td(Math.round(p.ratio * 100) + "%")}${td(p.status)}</tr>`).join("") || empty(9);
  $("rabManageBody").innerHTML = state.posts.map((p) => `<tr>${td(esc(p.name))}${td(esc(p.source))}${td(rb(p.estimate), 1)}${td(
    (canEdit() ? btn("editPost", p.id, "Edit") : "") + (canDelete() && !tx.some((t) => t.pos === p.name) ? btn("delPost", p.id, "Hapus") : ""), 1)}</tr>`).join("") || empty(4);

  const opts = state.posts.map((p) => `<option>${esc(p.name)}</option>`).join("");
  [["txPos", opts], ["txFilterPos", `<option value="ALL">Semua Pos</option>${opts}`]].forEach(([id, html]) => {
    const v = $(id).value; $(id).innerHTML = html; if ([...$(id).options].some((o) => o.value === v)) $(id).value = v;
  });
  const fp = $("txFilterPos").value, fs = $("txFilterStatus").value;
  $("txTableBody").innerHTML = rows.filter(({ t }) => (fp === "ALL" || t.pos === fp) && (fs === "ALL" || (fs === "TALANGAN" ? debt(t) > 0 : t.status === fs)))
    .map((r) => { const t = r.t; const acts = r.virtual ? "" : (t.proof ? btn("proof", t.id, "Nota") : "") +
      (canEdit() ? (t.status !== "Nota Valid" ? btn("valid", t.id, "Validasi") : "") + (debt(t) ? btn("repay", t.id, "Ganti") : "") + btn("editTx", t.id, "Edit") : "") +
      (canDelete() ? btn("delTx", t.id, "Hapus") : "");
      return `<tr>${td(esc(r.date))}${td(esc(t.pos))}${td(esc(r.desc) + (t.ref ? ` [${esc(t.ref)}]` : ""))}${td(r.in ? rb(r.in) : "-", 1)}${td(r.out ? rb(r.out) : "-", 1)}${td(rb(r.bal), 1)}${td(t.status)}<td class="py-2 px-3 text-right whitespace-nowrap action-col">${acts}</td></tr>`;
    }).join("") || empty(8);

  $("lpjSaldo").textContent = rb(bal); $("lpjValidPct").textContent = validPct + "%";
  const ready = tx.length && !owed && !waiting && bal >= 0;
  $("lpjReady").textContent = state.locked ? "Disahkan & Terkunci" : ready ? "Siap Tutup Buku" : "Perlu Tindak Lanjut";
  $("btnLock").hidden = role !== "admin";
  $("btnLock").textContent = state.locked ? "Buka Kunci Periode" : "Sahkan & Kunci Periode";

  const table = (head, body) => `<table><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${body.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`;
  $("report").innerHTML = `<h2>Laporan Pertanggungjawaban Keuangan<br>Sidang Umum &amp; Serah Terima Jabatan DRB</h2>
    <p>Dana masuk ${rb(income)} • Realisasi ${rb(out)} • Saldo kas ${rb(bal)} • Utang talangan ${rb(owed)}</p>
    <h3>Rekapitulasi per Pos</h3>${table(["Pos", "Estimasi", "Realisasi", "Selisih"], s.map((p) => [p.name, rb(p.estimate), rb(p.out), rb(p.diff)]))}
    <h3>Jurnal Kas</h3>${table(["Tanggal", "Uraian", "Masuk", "Keluar", "Saldo"], rows.map((r) => [r.date, r.desc, rb(r.in), rb(r.out), rb(r.bal)]))}
    <h3>Lampiran Nota</h3>${table(["No. Nota", "Tanggal", "Uraian", "Nominal", "Status"], tx.filter((t) => t.cashOut).map((t) => [t.ref || "-", t.date, t.desc, rb(t.cashOut), t.status]))}
    <div class="sign">${["Bendahara", "Ketua Panitia", "Ketua Umum"].map((j) => `<div>${j}<br><br><br><br>(....................)</div>`).join("")}</div>`;

  charts.forEach((c) => c.destroy()); charts = [];
  if (!window.Chart) return;
  const bySource = {}; s.forEach((p) => (bySource[p.source] = (bySource[p.source] || 0) + p.out));
  const opt = { responsive: true, maintainAspectRatio: false };
  charts = [
    new Chart($("barChart"), { type: "bar", data: { labels: s.map((p) => p.name), datasets: [{ label: "Estimasi RAB", data: s.map((p) => p.estimate), backgroundColor: "#94a3b8" }, { label: "Realisasi", data: s.map((p) => p.out), backgroundColor: "#0d9488" }] }, options: opt }),
    new Chart($("doughnutChart"), { type: "doughnut", data: { labels: Object.keys(bySource), datasets: [{ data: Object.values(bySource), backgroundColor: ["#0f172a", "#0d9488", "#f59e0b"] }] }, options: opt })
  ];
}

// ---------- aksi ----------
function showTab(name) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("hidden", p.id !== "tab-" + name));
  document.querySelectorAll(".tab-btn").forEach((b) => { const on = b.dataset.tab === name; b.classList.toggle("border-teal-400", on); b.classList.toggle("text-white", on); b.classList.toggle("border-transparent", !on); b.classList.toggle("text-slate-400", !on); });
}
function reset(form) { $(form).reset(); $(form === "txForm" ? "txEditId" : "rabEditId").value = ""; $(form === "txForm" ? "txCancelEdit" : "rabCancelEdit").classList.add("hidden"); $("txDate").value = today(); }
const fill = (map) => Object.entries(map).forEach(([k, v]) => ($(k).value = v));

document.addEventListener("click", guard(async (e) => {
  const tab = e.target.closest(".tab-btn"); if (tab) return showTab(tab.dataset.tab);
  const el = e.target.closest("[data-act]"); if (!el) return;
  const { act, id } = el.dataset;
  if (act === "detail") { showTab("jurnal"); $("txFilterPos").value = id; return render(); }
  const t = state.transactions.find((x) => x.id === id), p = state.posts.find((x) => x.id === id);
  if (act === "proof") return window.open(check(await sb.storage.from("nota").createSignedUrl(t.proof, 300)).signedUrl, "_blank");
  if (!canEdit() || (act.startsWith("del") && !canDelete())) return;
  if (act === "delPost" && confirm(`Hapus pos ${p.name}?`)) await remove("rab_posts", id);
  if (act === "delTx" && confirm(`Hapus transaksi "${t.desc}"?`)) await remove("transactions", id);
  if (act === "valid" && confirm(`Nota untuk "${t.desc}" sudah diperiksa?`)) await save("transactions", { ...t, status: "Nota Valid" });
  if (act === "repay" && confirm(`Catat penggantian ${rb(t.cashOut)} ke ${t.payer} hari ini?`)) await save("transactions", { ...t, repaid: today() });
  if (act === "editPost") { fill({ rabEditId: p.id, rabName: p.name, rabSource: p.source, rabEstimate: p.estimate }); $("rabCancelEdit").classList.remove("hidden"); $("rabName").focus(); }
  if (act === "editTx") { fill({ txEditId: t.id, txDate: t.date, txPos: t.pos, txIn: t.cashIn, txOut: t.cashOut, txDesc: t.desc, txStatus: t.status, txRef: t.ref, txPayer: t.payer, txRepaid: t.repaid }); $("txCancelEdit").classList.remove("hidden"); $("txDesc").focus(); }
}));

$("rabForm").addEventListener("submit", guard(async (e) => {
  e.preventDefault(); if (!canEdit()) return;
  const id = $("rabEditId").value || crypto.randomUUID(), name = $("rabName").value.trim();
  if (!name || state.posts.some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) return alert("Nama pos kosong atau sudah dipakai.");
  await save("rab_posts", { id, name, source: $("rabSource").value, estimate: Number($("rabEstimate").value) });
  reset("rabForm");
}));
$("txForm").addEventListener("submit", guard(async (e) => {
  e.preventDefault(); if (!canEdit()) return;
  const id = $("txEditId").value || crypto.randomUUID(), prev = state.transactions.find((t) => t.id === id);
  const t = { id, date: $("txDate").value, pos: $("txPos").value, cashIn: Number($("txIn").value), cashOut: Number($("txOut").value), desc: $("txDesc").value.trim(),
    status: $("txStatus").value, ref: $("txRef").value.trim(), payer: $("txPayer").value.trim(), repaid: $("txRepaid").value, proof: prev?.proof || "" };
  if (!t.pos) return alert("Buat pos anggaran dulu.");
  if (!t.cashIn && !t.cashOut) return alert("Isi dana masuk atau pengeluaran.");
  if (t.payer && (!t.cashOut || t.cashIn)) return alert("Talangan hanya untuk pengeluaran, tanpa dana masuk.");
  if (t.repaid && (!t.payer || t.repaid < t.date)) return alert("Tanggal diganti butuh nama penalang dan tidak boleh sebelum transaksi.");
  const file = $("txFile").files[0];
  if (file) {
    if (!online) return alert("Upload foto nota hanya tersedia di mode online.");
    t.proof = `${id}/${Date.now()}.${file.name.split(".").pop().replace(/\W/g, "")}`;
    check(await sb.storage.from("nota").upload(t.proof, file));
  }
  await save("transactions", t);
  reset("txForm");
}));
$("rabCancelEdit").onclick = () => reset("rabForm");
$("txCancelEdit").onclick = () => reset("txForm");
["rabSearch", "rabStatusFilter", "txFilterPos", "txFilterStatus"].forEach((id) => $(id).addEventListener("input", render));

const present = (on) => { document.body.classList.toggle("presentation-mode", on); if (on) showTab("dashboard"); $("btnPresentation").textContent = on ? "Keluar Paparan" : "Mode Paparan"; };
$("btnPresentation").onclick = () => present(!document.body.classList.contains("presentation-mode"));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") present(false); });
$("btnPrint").onclick = () => window.print();
$("btnLock").onclick = guard(async () => {
  if (role !== "admin" || !confirm(state.locked ? "Buka kunci periode?" : "Kunci periode? Data tidak bisa diubah.")) return;
  if (online) { check(await sb.from("app_settings").update({ locked: !state.locked }).eq("id", 1)); return load(); }
  state.locked = !state.locked; persist(); render();
});

function download(name, text, type) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href); }
$("btnExportJson").onclick = () => download("drb-finance-backup.json", JSON.stringify(state, null, 2), "application/json");
$("btnExportCsv").onclick = () => {
  const cell = (v) => `"${String(v).replace(/^[=+@\t\r]|^-(?!\d)/, "'$&").replaceAll('"', '""')}"`;
  const rows = [["Tanggal", "Pos", "Uraian", "Masuk_rb", "Keluar_rb", "Saldo_rb", "Status", "Ref"], ...ledger().map((r) => [r.date, r.t.pos, r.desc, r.in, r.out, r.bal, r.t.status, r.t.ref])];
  download("jurnal-kas-drb.csv", "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\n"), "text/csv");
};
$("importJsonInput").onchange = guard(async (e) => {
  const file = e.target.files[0]; e.target.value = "";
  if (!file) return;
  if (online || !canEdit()) return alert("Impor hanya untuk mode lokal yang tidak terkunci.");
  const data = normalize(JSON.parse(await file.text()));
  if (confirm("Timpa semua data dengan isi file ini?")) { state = data; persist(); render(); }
});

$("closeAuthModal").onclick = () => $("authModal").classList.add("hidden");
$("btnAuthModal").onclick = () => $("authModal").classList.remove("hidden");
$("btnSbLogin").onclick = guard(async () => { check(await sb.auth.signInWithPassword({ email: $("sbEmail").value.trim(), password: $("sbPassword").value })); $("sbPassword").value = ""; await load(); $("sbStatus").textContent = `Login berhasil (${role}).`; });
$("btnSbLogout").onclick = guard(async () => { await sb.auth.signOut(); await load(); $("sbStatus").textContent = "Sudah keluar."; });

$("txDate").value = today();
render();
guard(load)();
