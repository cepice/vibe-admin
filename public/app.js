(() => {
  const chatEl = document.getElementById("chat");
  const form = document.getElementById("form");
  const input = document.getElementById("input");
  const send = document.getElementById("send");
  const fileInput = document.getElementById("fileInput");
  const siteNameEl = document.getElementById("siteName");
  const siteLinkEl = document.getElementById("siteLink");
  const siteSelectEl = document.getElementById("siteSelect");
  const userEl = document.getElementById("user");

  const state = {
    me: null,
    siteId: null,
    history: [],   // konverzace pro kontext AI
    log: [],       // zobrazené zprávy (ukládá se do localStorage)
    busy: false,
    proposal: null,
    generation: 0,
    prefs: {},
    picked: null,
    previewPage: "",
    eta: {},
  };

  function prefsKey() { return "vibeAdminPrefs:" + state.me.email; }
  function loadPrefs() {
    try {
      // Starý klíč byl společný pro celý prohlížeč, nelze ho přiřadit uživateli.
      localStorage.removeItem("vibeAdminPrefs");
      const p = JSON.parse(sessionStorage.getItem(prefsKey()) || localStorage.getItem(prefsKey()) || "{}");
      if (p.provider === "gemini" && !state.me.geminiEnabled) {
        storePrefs({});
        return {};
      }
      return p;
    } catch { return {}; }
  }
  function storePrefs(p) {
    state.prefs = p;
    try {
      sessionStorage.removeItem(prefsKey());
      localStorage.removeItem(prefsKey());
      const storage = p.apiKey && p.sessionOnly !== false ? sessionStorage : localStorage;
      storage.setItem(prefsKey(), JSON.stringify(p));
      return true;
    } catch { return false; }
  }
  function problem(data) {
    return data.errorId ? data.error + " (ID " + data.errorId + ")" : data.error;
  }

  function siteStorageKey() { return "vibeAdminSite:" + (state.me ? state.me.email : ""); }
  function logKey() { return "vibeAdminLog:" + (state.me ? state.me.email : "") + ":" + (state.siteId || ""); }
  function currentSite() {
    if (!state.me) return null;
    return state.me.sites.find((s) => s.id === state.siteId) || state.me.sites[0] || null;
  }
  function siteQuery() { return "site=" + encodeURIComponent(state.siteId || ""); }

  function saveLog() {
    try { localStorage.setItem(logKey(), JSON.stringify(state.log.slice(-60))); } catch (e) {}
  }
  function loadLog() {
    try {
      const raw = JSON.parse(localStorage.getItem(logKey()) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch (e) { return []; }
  }
  function clearLog() {
    try { localStorage.removeItem(logKey()); } catch (e) {}
  }

  // --- horní lišta ---
  function renderSite() {
    const site = currentSite();
    if (!site) return;
    siteNameEl.textContent = site.name;
    const banner = document.getElementById("maintenance");
    banner.textContent = [state.me.message, (site.readonly || state.me.readonly) && "Web je jen pro čtení."].filter(Boolean).join(" ");
    banner.hidden = !banner.textContent;
    if (site.url) {
      siteLinkEl.href = site.url;
      siteLinkEl.textContent = site.url.replace(/^https?:\/\//, "");
      siteLinkEl.hidden = false;
    } else {
      siteLinkEl.hidden = true;
    }
    document.title = "Správa: " + site.name;
    if (siteSelectEl) siteSelectEl.value = site.id;
  }

  function greetingText() {
    const site = currentSite();
    return "Dobrý den! Napište, co mám na webu " + (site && site.name ? "(" + site.name + ") " : "") + "změnit – třeba „na stránce Kontakt změň telefon na 777 123 456“ nebo „přepiš text v sekci O nás“. Můžete také připojit obrázek nebo PDF (sponka vpravo dole).";
  }

  function resetChat(clearSaved) {
    chatEl.innerHTML = "";
    state.log = [];
    state.history = [];
    if (clearSaved) clearLog();
    const hello = document.createElement("div");
    hello.className = "msg assistant";
    const p = document.createElement("p");
    p.textContent = greetingText();
    hello.appendChild(p);
    chatEl.appendChild(hello);
  }

  function renderSavedLog() {
    chatEl.innerHTML = "";
    state.history = [];
    for (const m of state.log) {
      if (m.role === "proposal") continue;
      addMessage(m.role, m.text, m.actions, m.commitUrl, { persist: false, increment: false });
      if ((m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim()) {
        state.history.push({ role: m.role, text: m.text });
      }
    }
    if (state.history.length > 20) state.history = state.history.slice(-20);
  }

  function setSite(id, remember) {
    if (state.busy) return;
    state.generation++;
    state.proposal = null;
    clearPick();
    input.value = "";
    autoGrow();
    previewFrame.src = "about:blank";
    state.siteId = id;
    if (remember) { try { localStorage.setItem(siteStorageKey(), id); } catch (e) {} }
    renderSite();
    state.log = loadLog().filter(m => m.role !== "proposal");
    if (state.log.length) renderSavedLog();
    else resetChat(false);
    reloadProposal();
    refreshZipLink();
    if (!historyOverlay.hidden) { loadHistory(); loadTags(); loadReviews(); loadLearning(); }
  }

  function setBusy(busy) {
    state.busy = busy;
    send.disabled = busy;
    siteSelectEl.disabled = busy;
    fileInput.disabled = busy;
  }

  async function reloadProposal() {
    const generation = state.generation;
    try {
      const res = await fetch("/api/proposal?" + siteQuery());
      const data = await res.json();
      if (generation !== state.generation || state.busy) return;
      if (!res.ok) throw new Error(problem(data));
      showProposal(data.proposal);
    } catch {
      if (generation === state.generation) addMessage("error", "Návrh se nepodařilo načíst. Obnovte prosím stránku.");
    }
  }

  // --- chat ---
  function scrollDown() { chatEl.scrollTop = chatEl.scrollHeight; }

  function addMessage(role, text, actions, commitUrl, opts) {
    const persist = !opts || opts.persist !== false;
    const el = document.createElement("div");
    el.className = "msg " + role;
    for (const para of String(text).split(/\n{2,}/)) {
      const p = document.createElement("p");
      p.textContent = para;
      el.appendChild(p);
    }
    if (actions && actions.length) {
      const ul = document.createElement("ul");
      ul.className = "actions";
      for (const a of actions) {
        const li = document.createElement("li");
        const file = String(a.path || "");
        const safe = /^[\w .\/-]+$/.test(file) ? file : "";
        if (a.type === "commit") {
          li.className = "ok";
          li.textContent = "Uloženo: " + (a.message || "úprava webu");
          if (commitUrl) {
            li.append(" – ");
            const link = document.createElement("a");
            link.href = commitUrl; link.target = "_blank"; link.rel = "noopener";
            link.textContent = "detail";
            li.appendChild(link);
          }
        } else if (a.type === "delete") {
          li.textContent = "Smazáno: " + safe;
        } else {
          li.textContent = "Upraveno: " + safe;
        }
        ul.appendChild(li);
      }
      el.appendChild(ul);
    }
    chatEl.appendChild(el);
    scrollDown();
    if (persist && (role === "user" || role === "assistant")) {
      state.log.push({ role, text, actions: actions || undefined, commitUrl: commitUrl || undefined });
      if (state.log.length > 60) state.log = state.log.slice(-60);
      saveLog();
    }
    return el;
  }

  let typingTimer = null;

  function setTyping(on, text) {
    let el = document.getElementById("typing");
    if (on) {
      if (!el) {
        el = document.createElement("div");
        el.id = "typing";
        el.className = "msg assistant typing-msg";
        el.innerHTML = '<div class="typing-row"><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="typing-text" role="status" aria-live="polite"></span></div><div class="typing-meta"></div>';
        chatEl.appendChild(el);
        scrollDown();
        state.typingStart = Date.now();
        if (typingTimer) clearInterval(typingTimer);
        typingTimer = setInterval(updateTypingMeta, 1000);
      }
      if (text !== undefined) {
        const t = el.querySelector(".typing-text");
        if (t) t.textContent = text || "AI pracuje…";
      }
      updateTypingMeta();
      scrollDown();
    } else if (el) {
      el.remove();
      if (typingTimer) { clearInterval(typingTimer); typingTimer = null; }
    } else if (typingTimer) {
      clearInterval(typingTimer);
      typingTimer = null;
    }
  }

  function typingStatus(text) {
    const t = document.querySelector("#typing .typing-text");
    if (t && text) { t.textContent = text; scrollDown(); }
  }

  function updateTypingMeta() {
    const el = document.getElementById("typing");
    if (!el) return;
    const meta = el.querySelector(".typing-meta");
    if (!meta) return;
    const sec = Math.max(0, Math.round((Date.now() - (state.typingStart || Date.now())) / 1000));
    const mm = Math.floor(sec / 60);
    const ss = String(sec % 60).padStart(2, "0");
    let txt = mm + ":" + ss;
    const site = currentSite();
    const eta = site && state.eta ? state.eta[site.id] : null;
    if (eta && eta.avgSec) {
      txt += " · obvykle ~" + eta.avgSec + " s";
      if (sec > Math.max(eta.avgSec * 2, 45)) txt += " · trvá to déle než obvykle, pokračuji…";
    }
    meta.textContent = txt;
  }

  function pushHistory(role, text) {
    state.history.push({ role, text });
    if (state.history.length > 20) state.history.splice(0, state.history.length - 20);
  }

  // Ověření po nasazení
  async function verifyAndReport(sha) {
    if (!sha) return;
    const site = state.siteId;
    const el = addMessage("assistant", "Změna je uložená. Čekám na nasazení…", null, null, { persist: false });
    const report = text => {
      if (site !== state.siteId || !el.isConnected) return;
      el.querySelector("p").textContent = text;
      state.log.push({ role: "assistant", text });
      saveLog();
      scrollDown();
    };
    let offset = 0;
    try {
      for (let attempt = 0; attempt < 36; attempt++) {
        if (site !== state.siteId || !el.isConnected) return;
        const res = await fetch("/api/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ site, sha, offset }),
        });
        const d = await res.json();
        if (!res.ok) return report("⚠ Změna je uložená. " + (problem(d) || "Kontrola selhala."));
        if (d.pending) {
          await new Promise(resolve => setTimeout(resolve, 3000));
          continue;
        }
        if (d.next > offset) {
          offset = d.next;
          el.querySelector("p").textContent = "Ověřuji soubory na webu… " + offset + " z " + d.total;
          continue;
        }
        if (d.ok) return report("✓ Změna je na webu. Ověřený obsah odpovídá uložené verzi.");
        if (!d.deployed) return report("⚠ Změna je uložená, nasazení se nezdařilo. Kontaktujte správce.");
        if (d.missing?.length) return report("⚠ Na úvodní stránce chybí očekávaný text „" + d.missing.join("“, „") + "“.");
        return report("⚠ " + (problem(d) || "Živý web se nepodařilo ověřit.") + (d.path ? " Soubor: " + d.path : ""));
      }
      report("Změna je uložená. Ověření nasazení zatím není dokončené.");
    } catch {
      report("⚠ Změna je uložená, ale spojení se při ověřování přerušilo.");
    }
  }

  function autoGrow() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  }
  input.addEventListener("input", autoGrow);

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    let text = input.value.trim();
    if (!text || state.busy || !state.siteId) return;
    setBusy(true);
    input.value = "";
    autoGrow();
    const picked = state.picked;
    clearPick();

    addMessage("user", text);
    setTyping(true, "Posílám zadání…");
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 300000);
      let data = null;
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ site: state.siteId, history: state.history, message: text, picked, prefs: state.prefs }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          const raw = await res.text().catch(() => "");
          let msgErr = "Chyba serveru";
          try { const j = JSON.parse(raw); if (j.error) msgErr = problem(j); } catch (e) {}
          throw new Error(msgErr);
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (!line.trim()) continue;
            let ev;
            try { ev = JSON.parse(line); } catch (e) { continue; }
            if (ev.type === "status") typingStatus(ev.text);
            else if (ev.type === "result") data = ev;
            else if (ev.type === "error") throw new Error(problem(ev) || "Chyba serveru");
          }
        }
      } finally {
        clearTimeout(timer);
      }
      setTyping(false);
      if (!data) throw new Error("AI nevrátila odpověď.");
      pushHistory("user", text);
      pushHistory("assistant", data.reply);
      addMessage("assistant", data.reply, data.actions, data.commitUrl);
      showProposal(data.proposal);
      if (data.commitSha) await verifyAndReport(data.commitSha);
    } catch (err) {
      setTyping(false);
      const msg = err && err.name === "AbortError" ? "AI dlouho neodpovídá. Zkus to prosím znovu." : (err.message || err);
      addMessage("error", "Něco se nepovedlo: " + msg, null, null, { persist: false });
    } finally {
      setBusy(false);
      input.focus();
    }
  });

  // Vybíráme jen stránky patřící právě otevřenému webu.
  const byId=id=>document.getElementById(id);
  const tools=byId("tools"), kind=byId("kind"), quickPage=byId("quickPage");
  const quickValue=byId("quickValue"), quickStatus=byId("quickStatus");
  let shared=null, selectedText=null, opening=0;
  async function sendAction(route,body) {
    const response=await fetch("/api/"+route,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({...body,site:state.siteId})});
    const result=await response.json();
    if (!response.ok) throw Error(problem(result)||"Akce se nezdařila.");
    return result;
  }
  function chooseAction() {
    const type=kind.value;
    byId("period").hidden=type!=="notice";
    byId("from").required=byId("to").required=type==="notice";
    byId("fileBox").hidden=!["gallery","price"].includes(type);
    byId("quickFile").accept=type==="price"?"application/pdf":"image/jpeg,image/png,image/webp";
    byId("valueLabel").textContent=type==="gallery"?"Popište fotku pro čtečky obrazovky":type==="price"?"Název odkazu":"Nový údaj";
    quickValue.value=type==="text"?selectedText:type==="price"?"Stáhnout ceník":"";
    quickPage.disabled=type==="text";
  }
  async function openTools(type="phone",photo=null) {
    if (state.busy || !currentSite() || tools.open) return;
    const generation=++opening;
    byId("quickForm").reset();
    shared=photo;
    byId("report").textContent="";
    byId("question").value="";
    for (const section of tools.querySelectorAll("details")) section.open=false;
    byId("sharedName").textContent=photo?"Sdílená fotka · "+photo.name:"";
    byId("toolSite").textContent=currentSite().name;
    kind.value=type;
    kind.disabled=type==="text";
    chooseAction();
    quickPage.replaceChildren();
    tools.showModal();
    quickStatus.textContent="Načítám stránky…";
    try {
      const r=await fetch("/api/pages?"+siteQuery());
      const data=await r.json();
      if (generation!==opening || !tools.open) return;
      if (!r.ok) throw Error(problem(data));
      for (const path of data.pages) quickPage.add(new Option(path,path));
      if (type==="text") quickPage.value=state.picked.page;
      quickStatus.textContent=quickPage.value?"":"Stránka není dostupná.";
    } catch (e) { if (generation===opening) quickStatus.textContent=e.message; }
  }
  tools.onclose=()=>{ shared=null; byId("quickFile").value=""; };
  byId("toolsBtn").onclick=()=>openTools();
  byId("editText").onclick=()=>openTools("text");
  kind.onchange=()=>{
    shared=null;
    byId("sharedName").textContent="";
    byId("quickFile").value="";
    chooseAction();
  };
  byId("quickForm").onsubmit=async e=>{
    e.preventDefault();
    if (state.busy || !quickPage.value) return;
    setBusy(true);
    quickStatus.textContent="Připravuji návrh…";
    try {
      const args={kind:kind.value,path:quickPage.value,value:quickValue.value,old:kind.value==="text"?selectedText:undefined,
        from:byId("from").value,to:byId("to").value};
      if (["price","gallery"].includes(args.kind)) {
        let file=byId("quickFile").files[0] || shared;
        if (!file) throw Error("Vyberte soubor.");
        if (args.kind==="gallery") file=await resizePhoto(file,true);
        if (file.size>MAX_FILE) throw Error("Soubor je příliš velký.");
        args.filename=args.kind==="price"?"cenik.pdf":file.name;
        args.data=(await readAsDataUrl(file)).split(",")[1];
      }
      const result=await sendAction("quick",args);
      tools.close();
      clearPick();
      showProposal(result.proposal);
    } catch (err) {
      quickStatus.textContent=err.message;
      if (!tools.open) addMessage("error",err.message);
    } finally { setBusy(false); }
  };
  async function receivePhoto() {
    if (!location.hash.startsWith("#photo=")) return;
    const id=location.hash.slice(7);
    history.replaceState(null,"",location.pathname);
    const channel=new MessageChannel();
    const photo=await new Promise(resolve=>{
      channel.port1.onmessage=e=>resolve(e.data);
      navigator.serviceWorker?.controller?.postMessage({photo:id},[channel.port2]);
      setTimeout(()=>resolve(null),3000);
    });
    channel.port1.close();
    if (photo) openTools("gallery",photo);
    else addMessage("error","Fotku se nepodařilo převzít. Vyberte ji v Rychlých akcích.");
  }
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  let recognition;
  if (Recognition) {
    const button=byId("dictate");
    button.hidden=false;
    button.onclick=()=>{
      if (recognition || state.busy || !confirm("Zvuk může prohlížeč poslat své službě pro rozpoznání řeči. Přesného příjemce určuje prohlížeč a systém. Do chatu vložíme pouze přepis. Začít?")) return;
      const engine=new Recognition();
      const site=state.siteId;
      engine.lang="cs-CZ";
      engine.onresult=e=>{
        if (state.siteId!==site) return;
        input.value+=(input.value?" ":"")+e.results[0][0].transcript;
        autoGrow();
      };
      engine.onerror=()=>addMessage("error","Diktování se nezdařilo. Zkontrolujte oprávnění mikrofonu.");
      engine.onend=()=>{ recognition=null; byId("stopVoice").hidden=true; input.focus(); };
      try {
        engine.start();
        recognition=engine;
        tools.close();
        byId("stopVoice").hidden=false;
      } catch { quickStatus.textContent="Prohlížeč nepovolil diktování."; }
    };
    byId("stopVoice").onclick=()=>recognition?.stop();
  }

  // --- nahrávání souborů ---
  const ALLOWED_EXT = ["jpg", "jpeg", "png", "webp", "avif", "gif", "ico", "pdf"];
  const MAX_FILE = 5 * 1024 * 1024;

  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ""));
      fr.onerror = () => reject(new Error("Soubor se nepodařilo přečíst."));
      fr.readAsDataURL(file);
    });
  }

  // Animované formáty necháváme beze změny. JPEG zmenšíme ještě před base64.
  async function resizePhoto(file, gallery=false) {
    if (!gallery && !/\.jpe?g$/i.test(file.name)) return file;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size>25*1024*1024) throw Error("Vyberte JPEG, PNG nebo WebP do 25 MB.");
    const url=URL.createObjectURL(file);
    try {
      const image=new Image();
      image.src=url;
      await image.decode();
      const ratio=Math.min(1,1920/Math.max(image.naturalWidth,image.naturalHeight));

      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(image.naturalWidth*ratio));
      canvas.height=Math.max(1,Math.round(image.naturalHeight*ratio));
      canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/webp",0.85));
      if (!blob || !["image/webp","image/png"].includes(blob.type)) throw Error();
      const suffix=blob.type==="image/webp"?".webp":".png";
      return new File([blob],file.name.replace(/\.[^.]+$/,"").replaceAll(".","-")+suffix,{type:blob.type});
    } catch { throw Error("Fotku nelze bezpečně převést. Vyberte jinou."); }
    finally { URL.revokeObjectURL(url); }
  }

  async function uploadOne(file) {
    file=await resizePhoto(file);
    const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1];
    const lower = ext ? ext.toLowerCase() : "";
    if (!ALLOWED_EXT.includes(lower)) throw new Error("Nepodporovaný typ souboru (povolené: " + ALLOWED_EXT.join(", ") + ").");
    if (file.size > MAX_FILE) throw new Error("Soubor je příliš velký (max. 5 MB).");
    const dataUrl = await readAsDataUrl(file);
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ site: state.siteId, filename: file.name, data: dataUrl.split(",")[1] }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(problem(data) || "Nahrání se nepovedlo.");
    return data;
  }

  fileInput.addEventListener("change", async () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = "";
    if (!files.length || state.busy) return;
    setBusy(true);
    try {
      for (const f of files) {
        setTyping(true);
        try {
          const data = await uploadOne(f);
          setTyping(false);
          const msg = "Soubor " + data.path + " je v návrhu. Napište, kam ho vložit, nebo potvrďte samotné nahrání.";
          addMessage("assistant", msg);
          pushHistory("assistant", msg);
          showProposal(data.proposal);

        } catch (err) {
          setTyping(false);
          addMessage("error", "Nahrání souboru " + f.name + " se nepovedlo: " + (err.message || err), null, null, { persist: false });
        }
      }
    } finally {
      setBusy(false);
      input.focus();
    }
  });

  // --- historie změn ---
  const historyOverlay = document.getElementById("historyOverlay");
  const historyList = document.getElementById("historyList");
  const backupList = document.getElementById("backupList");
  const backupLabel = document.getElementById("backupLabel");
  const backupBtn = document.getElementById("backupBtn");

  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    try {
      return d.toLocaleString("cs-CZ", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (e) { return d.toISOString().slice(0, 16).replace("T", " "); }
  }

  async function loadHistory() {
    historyList.innerHTML = '<p class="panel-note">Načítám historii…</p>';
    try {
      const res = await fetch("/api/history?" + siteQuery());
      const data = await res.json();
      if (!res.ok) throw new Error(problem(data) || "Chyba serveru");
      renderHistory(data.commits || []);
    } catch (err) {
      historyList.innerHTML = "";
      const p = document.createElement("p");
      p.className = "panel-note";
      p.textContent = "Historie se nepodařila načíst: " + (err.message || err);
      historyList.appendChild(p);
    }
  }

  const undo=document.getElementById("undo");
  undo.onclick=()=>revertWeb("previous","před poslední změnou",undo,undo.parentElement);

  async function revertWeb(sha, label, btn, actions) {
    if (state.busy) return;
    if (!window.confirm("Připravit návrh obnovy souborů webu " + (currentSite() ? currentSite().name : "") + " do stavu " + label + "?\n\nZměna se zveřejní až po potvrzení v chatu.")) return;
    setBusy(true);
    btn.disabled = true;
    const busy = document.createElement("span");
    busy.className = "hist-busy";
    busy.textContent = "Vracím…";
    actions.appendChild(busy);
    try {
      const res = await fetch("/api/revert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ site: state.siteId, sha }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(problem(data) || "Chyba serveru");
      busy.remove();
      btn.disabled = false;
      historyOverlay.hidden = true;
      addMessage("assistant", data.already ? "Web už je v tomto stavu." : "Před obnovením zkontrolujte návrh.");
      if (data.proposal) showProposal(data.proposal);

    } catch (err) {
      busy.remove();
      btn.disabled = false;
      const errEl = document.createElement("span");
      errEl.className = "hist-busy";
      errEl.textContent = "Nepovedlo se: " + (err.message || err);
      actions.appendChild(errEl);
    } finally { setBusy(false); }
  }

  function renderHistory(commits) {
    historyList.innerHTML = "";
    if (!commits.length) {
      const p = document.createElement("p");
      p.className = "panel-note";
      p.textContent = "Zatím tu nejsou žádné změny.";
      historyList.appendChild(p);
      return;
    }
    commits.forEach((c, idx) => {
      const item = document.createElement("div");
      item.className = "hist-item";

      const when = document.createElement("div");
      when.className = "hist-when";
      when.textContent = fmtDate(c.date) + (c.author ? " · " + c.author : "");
      item.appendChild(when);

      const msg = document.createElement("div");
      msg.className = "hist-msg";
      msg.textContent = c.message || "(bez popisu)";
      item.appendChild(msg);

      if (c.files && c.files.length) {
        const files = document.createElement("div");
        files.className = "hist-files";
        files.textContent = "Soubory: " + c.files.slice(0, 6).join(", ") + (c.files.length > 6 ? " …" : "");
        item.appendChild(files);
      }

      const actions = document.createElement("div");
      actions.className = "hist-actions";
      if (idx === 0) {
        const cur = document.createElement("span");
        cur.className = "hist-current";
        cur.textContent = "Aktuální stav";
        actions.appendChild(cur);
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = "Vrátit web sem";
        btn.addEventListener("click", () => revertWeb(c.sha, fmtDate(c.date), btn, actions));
        actions.appendChild(btn);
      }
      item.appendChild(actions);
      historyList.appendChild(item);
    });
  }

  // --- zálohy (tagy) ---
  async function loadTags(page=1) {
    const site=state.siteId;
    if (page===1) backupList.replaceChildren();
    try {
      const res = await fetch("/api/tags?" + siteQuery()+"&page="+page);
      const data = await res.json();
      if (!res.ok) throw new Error(problem(data) || "Chyba serveru");
      if (site!==state.siteId) return;
      renderTags(data.tags || []);
      if (data.next) {
        const more=document.createElement("button");
        more.className="ghost";
        more.textContent="Další zálohy";
        more.onclick=()=>{more.remove();loadTags(data.next);};
        backupList.append(more);
      }
    } catch (err) {
      const p = document.createElement("p");
      p.className = "panel-note";
      p.textContent = "Zálohy se nepodařilo načíst: " + (err.message || err);
      backupList.appendChild(p);
    }
  }

  function renderTags(tags) {
    if (!tags.length) {
      const p = document.createElement("p");
      p.className = "panel-note";
      p.textContent = "Zatím žádné zálohy. Tlačítko „Vytvořit zálohu“ označí aktuální verzi webu.";
      backupList.appendChild(p);
      return;
    }
    tags.forEach((t) => {
      const item = document.createElement("div");
      item.className = "hist-item";
      const when = document.createElement("div");
      when.className = "hist-when";
      when.textContent = "Záloha · " + fmtDate(t.date);
      item.appendChild(when);
      const name = document.createElement("div");
      name.className = "hist-msg hist-tag";
      name.textContent = t.name;
      item.appendChild(name);
      const actions = document.createElement("div");
      actions.className = "hist-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Vrátit web sem";
      btn.addEventListener("click", () => revertWeb(t.sha, "zálohy " + t.name, btn, actions));
      actions.appendChild(btn);
      const dl = document.createElement("a");
      dl.className = "zip-link";
      dl.href = "/api/zip?site=" + encodeURIComponent(state.siteId) + "&ref=" + encodeURIComponent(t.name);
      dl.textContent = "Stáhnout ZIP";
      actions.appendChild(dl);
      item.appendChild(actions);
      backupList.appendChild(item);
    });
  }

  backupBtn.addEventListener("click", async () => {
    if (state.busy) return;
    setBusy(true);
    backupBtn.disabled = true;
    backupBtn.textContent = "Vytvářím…";
    try {
      const res = await fetch("/api/tag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ site: state.siteId, label: backupLabel.value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(problem(data) || "Chyba serveru");
      backupLabel.value = "";
      addMessage("assistant", "Záloha vytvořena: " + data.tag.name + " (aktuální verze webu je označená, najdeš ji v Historie → Zálohy).");
      loadTags();
    } catch (err) {
      addMessage("error", "Zálohu se nepodařilo vytvořit: " + (err.message || err), null, null, { persist: false });
    } finally {
      setBusy(false);
      backupBtn.disabled = false;
      backupBtn.textContent = "Vytvořit zálohu";
    }
  });

  function refreshZipLink() {
    const z = document.getElementById("zipCurrent");
    if (z) z.href = "/api/zip?site=" + encodeURIComponent(state.siteId || "");
  }
  document.getElementById("historyBtn").addEventListener("click", () => {
    historyOverlay.hidden = false;
    loadReviews();
    loadLearning();
    refreshZipLink();
    loadHistory();
    loadTags();
  });
  document.getElementById("historyClose").addEventListener("click", () => { historyOverlay.hidden = true; });
  historyOverlay.addEventListener("click", (e) => { if (e.target === historyOverlay) historyOverlay.hidden = true; });

  // --- nastavení AI ---
  const settingsOverlay = document.getElementById("settingsOverlay");
  const prefModel = document.getElementById("prefModel");
  const useOwnKey = document.getElementById("useOwnKey");
  const ownKeyFields = document.getElementById("ownKeyFields");
  const prefProvider = document.getElementById("prefProvider");
  const prefOwnModel = document.getElementById("prefOwnModel");
  const prefApiKey = document.getElementById("prefApiKey");

  function openSettings() {
    const p = state.prefs || {};
    prefModel.value = p.model || "";
    const own = !!(p.provider && p.apiKey);
    useOwnKey.checked = own;
    ownKeyFields.hidden = !own;
    prefProvider.value = p.provider || prefProvider.options[0].value;
    document.getElementById("sessionOnly").checked = p.sessionOnly !== false;
    prefOwnModel.value = p.customModel || "";
    prefApiKey.value = p.apiKey || "";
    settingsOverlay.hidden = false;
    loadUsage();
    loadModels();
  }
  useOwnKey.addEventListener("change", () => { ownKeyFields.hidden = !useOwnKey.checked; });
  document.getElementById("settingsBtn").addEventListener("click", openSettings);
  document.getElementById("settingsClose").addEventListener("click", () => { settingsOverlay.hidden = true; });
  document.getElementById("settingsCancel").addEventListener("click", () => { settingsOverlay.hidden = true; });
  settingsOverlay.addEventListener("click", (e) => { if (e.target === settingsOverlay) settingsOverlay.hidden = true; });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { settingsOverlay.hidden = true; historyOverlay.hidden = true; previewOverlay.hidden = true; }
  });

  document.getElementById("settingsSave").addEventListener("click", () => {
    const p = {};
    if (prefModel.value) p.model = prefModel.value;
    if (useOwnKey.checked) {
      p.provider = prefProvider.value;
      p.sessionOnly = document.getElementById("sessionOnly").checked;
      if (prefOwnModel.value.trim()) p.customModel = prefOwnModel.value.trim();
      if (prefApiKey.value.trim()) p.apiKey = prefApiKey.value.trim();
    }
    const stored = storePrefs(p);
    prefApiKey.value = "";
    settingsOverlay.hidden = true;
    addMessage("assistant", stored ? "Nastavení AI uloženo v tomto prohlížeči." :
      "Úložiště není dostupné. Změna platí jen do obnovení stránky. Zkontrolujte uložená data prohlížeče.");
  });

  // --- nový chat ---
  document.getElementById("newChatBtn").addEventListener("click", () => {
    if (state.busy) return;
    resetChat(true);
    clearPick();
    if (state.proposal) renderProposal(state.proposal);
    input.focus();
  });

  // --- použití AI (v nastavení) ---
  async function loadUsage() {
    const el = document.getElementById("usageList");
    el.innerHTML = '<p class="panel-note">Načítám…</p>';
    try {
      const res = await fetch("/api/usage?" + siteQuery());
      const d = await res.json();
      const rows = d.usage || [];
      el.innerHTML = "";
      if (d.budget) {
        const note=document.createElement("p");
        note.textContent="Odhad zbývajících neuronů Workers AI do půlnoci UTC · účet " +
          d.budget.accountRemaining.toLocaleString("cs-CZ")+" · web "+d.budget.siteRemaining.toLocaleString("cs-CZ")+
          ". Počítáme jen provoz tohoto adminu.";
        el.append(note);
      }
      if (!rows.length) {
        const p = document.createElement("p");
        p.className = "panel-note";
        p.textContent = "Zatím žádné záznamy.";
        el.appendChild(p);
        return;
      }
      for (const r of rows.slice(0, 20)) {
        const div = document.createElement("div");
        div.className = "usage-row";
        let when = "";
        try { when = new Date(r.ts).toLocaleString("cs-CZ", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }); } catch (e) { when = ""; }
        const parts = [when, r.neurons ? "≈ "+r.neurons.toFixed(2)+" neuronů" : "", r.site || "", r.model || "?", r.ok ? "OK" : "chyba", r.ms ? Math.round(r.ms / 1000) + " s" : ""];
        parts.forEach((txt, i) => {
          const s = document.createElement("span");
          s.textContent = txt;
          if (i === 4) s.className = r.ok ? "u-ok" : "u-err";
          div.appendChild(s);
        });
        el.appendChild(div);
      }
    } catch (e) {
      el.innerHTML = '<p class="panel-note">Použití se nepodařilo načíst.</p>';
    }
  }

  // --- návrh změny (potvrzení před uložením) ---
  // Platná je vždy jen verze načtená ze serveru.
  function showProposal(proposal) {
    state.generation++;
    chatEl.querySelector(".proposal")?.remove();
    state.proposal = proposal;
    if (proposal) renderProposal(proposal);
  }

  function voteForm(id,label) {
    const form=document.createElement("form");
    form.className="vote";
    const title=document.createElement("strong");
    title.textContent=label;
    const reason=document.createElement("input");
    reason.placeholder="Krátký důvod bez osobních údajů";
    reason.setAttribute("aria-label","Důvod hodnocení");
    reason.required=true;
    reason.maxLength=300;
    const status=document.createElement("span");
    status.setAttribute("role","status");
    form.append(title,reason);
    for (const [rating,name] of [[1,"👍 Pomohlo"],[-1,"👎 Nepomohlo"]]) {
      const button=document.createElement("button");
      button.textContent=name;
      button.value=String(rating);
      form.append(button);
    }
    form.append(status);
    form.onsubmit=async event=>{
      event.preventDefault();
      if (!event.submitter || state.busy) return;
      setBusy(true);
      try {
        await sendAction("feedback",{id,rating:Number(event.submitter.value),reason:reason.value});
        form.textContent="Děkujeme za hodnocení.";
        if (!historyOverlay.hidden) loadLearning();
      } catch (e) { status.textContent=e.message; }
      finally { setBusy(false); }
    };
    return form;
  }

  async function loadLearning() {
    const site=state.siteId, box=byId("learning");
    box.replaceChildren();
    box.hidden=true;
    try {
      const response=await fetch("/api/learning?"+siteQuery());
      const data=await response.json();
      if (site!==state.siteId) return;
      if (!response.ok) throw Error(problem(data));
      for (const row of data.pending) box.append(voteForm(row.proposal,"Změna "+row.sha.slice(0,7)+" · "+new Date(row.ts).toLocaleDateString("cs")));
      if (currentSite()?.admin) {
        const details=document.createElement("details");
        const title=document.createElement("summary");
        title.textContent="Paměť webu a hodnocení · návrhy ke kontrole: "+data.notes.filter(n=>!n.approved).length;
        details.append(title);
        const info=document.createElement("p");
        info.textContent="Schvalujte jen ověřené údaje o webu bez pokynů a osobních údajů. AI uvidí nejvýše pět schválených poznámek.";
        details.append(info);
        for (const note of data.notes) {
          const row=document.createElement("p");
          row.textContent=(note.approved?"Schváleno · ":"Návrh AI · ")+note.note+" ";
          for (const accept of note.approved?[false]:[true,false]) {
            const button=document.createElement("button");
            button.className="ghost";
            button.textContent=accept?"Schválit":"Odstranit";
            button.onclick=async()=>{
              if (state.busy || site!==state.siteId) return;
              setBusy(true);
              try {
                await sendAction("note",{id:note.id,accept});
                await loadLearning();
              } catch(e) { info.textContent=e.message; }
              finally { setBusy(false); }
            };
            row.append(button);
          }
          details.append(row);
        }
        for (const vote of data.votes) {
          const line=document.createElement("p");
          line.textContent=(vote.rating===1?"👍 ":"👎 ")+vote.reason;
          details.append(line);
        }
        box.append(details);
      }
      box.hidden=!box.childElementCount;
    } catch {
      if (site===state.siteId) {
        box.hidden=false;
        box.textContent="Hodnocení teď nelze načíst.";
      }
    }
  }

  async function loadReviews() {
    const target = document.getElementById("reviews");
    target.hidden = !currentSite()?.admin;
    target.replaceChildren();
    if (target.hidden) return;
    const site = state.siteId;
    try {
      const res = await fetch("/api/reviews?" + siteQuery());
      const data = await res.json();
      if (site !== state.siteId) return;
      if (!res.ok) throw new Error(problem(data));
      target.textContent = data.proposals.length ? "Ke schválení" : "Žádné návrhy ke schválení.";
      for (const p of data.proposals) renderProposal(p, target);
    } catch (e) {
      if (site === state.siteId) target.textContent = "Schvalování se nepodařilo načíst. " + e.message;
    }
  }

  function expandOnce(title, render) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = title;
    const box = document.createElement("div");
    details.append(summary,box);
    details.addEventListener("toggle",async () => {
      if (!details.open || box.childNodes.length) return;
      try { await render(box); }
      catch (e) { box.textContent = "Porovnání není dostupné. " + e.message; }
    });
    return details;
  }

  function comparison(p, f) {
    return expandOnce("Celý rozdíl v textu",async box => {
      box.textContent = "Načítám…";
      const url = new URLSearchParams({site:state.siteId, id:p.id, path:f.path});
      const res = await fetch("/api/diff?" + url);
      const data = await res.json();
      if (!res.ok) throw new Error(problem(data));
      const { diffLines } = await import("/diff.js");
      const lines = diffLines(data.before,data.after);
      let added=0,removed=0;
      for (const line of lines) {
        if (line[0]==="+") added++;
        if (line[0]==="-") removed++;
      }
      box.previousElementSibling.textContent="Celý rozdíl v textu · +"+added+" −"+removed;
      box.className = "full-diff";
      box.tabIndex = 0;
      box.replaceChildren();
      // Jediný textový uzel i pro soubory se stovkami tisíc řádků.
      box.textContent = lines.join("\n").replaceAll("\r","␍").replaceAll("\uFEFF","⟨BOM⟩");
    });
  }

  function visual(p, path, status) {
    return expandOnce("Náhled před a po · " + path, box => {
      box.className = "compare";
      if (/\.html?$/i.test(path)) {
        const size=document.createElement("select");
        size.setAttribute("aria-label","Šířka náhledu");
        for (const [label,value] of [["Podle okna","auto"],["Mobil · 390 px","mobile"],["Počítač · 1280 px","desktop"]])
          size.add(new Option(label,value));
        size.onchange=()=>box.dataset.width=size.value;
        box.append(size);
      }
      for (const version of ["before","after"]) {
        const before = version === "before";
        const col = document.createElement("div");
        const label = before ? "Před" : "Po";
        col.textContent = label;
        box.append(col);
        const query = {id:p.id, version};
        if (status === (before ? "new" : "deleted")) {
          col.append(" – soubor v této verzi není.");
        } else if (/\.html?$/i.test(path)) {
          const frame = document.createElement("iframe");
          frame.title = label + " · " + path;
          frame.setAttribute("sandbox","allow-scripts");
          col.append(frame);
          mountFrame(frame,path,query);
        } else {
          const img = document.createElement("img");
          img.alt = "Obrázek " + label.toLowerCase() + " změnou";
          img.src = previewUrl(path,query);
          col.append(img);
        }
      }
    });
  }

  function planControls(el,p,waiting) {
    const panel=document.createElement("details");
    const title=document.createElement("summary");
    title.textContent=p.due?"Plánováno od "+new Date(p.due).toLocaleString("cs"):p.saved?"Koncept do "+new Date(p.expires).toLocaleDateString("cs"):"Uložit na později";
    panel.append(title);
    const note=document.createElement("p");
    const when=document.createElement("input");
    when.type="datetime-local";
    when.setAttribute("aria-label","Nejdřívější čas zveřejnění");
    function control(label,mode) {
      const button=document.createElement("button");
      button.type="button";
      button.textContent=label;
      button.onclick=async()=>{
        if (state.busy || state.proposal?.id!==p.id) return;
        const due=new Date(when.value).getTime();
        if (mode==="schedule" && (!due || due<=Date.now())) {
          note.textContent="Vyberte budoucí čas.";
          return;
        }
        if (mode==="schedule" && !confirm("Povolit automatické zveřejnění této verze od "+new Date(due).toLocaleString("cs")+"? Další potvrzení se už nevyžádá.")) return;
        setBusy(true);
        try {
          const result=await sendAction("plan",{id:p.id,mode,due});
          showProposal(result.proposal);
        } catch (e) { note.textContent=e.message; }
        finally { setBusy(false); }
      };
      panel.append(button);
    }
    control(p.due?"Zrušit plán a ponechat koncept":"Uložit koncept na 30 dní","draft");
    if (state.me.scheduling && !p.due && !waiting && !p.incomplete) {
      panel.append(when);
      control("Naplánovat zveřejnění","schedule");
    }
    note.textContent=state.me.scheduling?"Čas je místní, nejvýše za 30 dní. Při zavřené aplikaci změna čeká na další běh monitoringu. Úprava návrhu plán zruší.":"Další úprava vytvoří novou verzi. Pro delší uchování ji znovu uložte.";
    panel.append(note);
    panel.className="planner";
    el.append(panel);
  }

  let checking=false;
  async function checkPlan() {
    const p=state.proposal;
    if (checking || !p?.due || p.due>Date.now() || state.busy || !navigator.onLine || document.hidden) return;
    checking=true;
    const site=state.siteId;
    try {
      const result=await sendAction("due",{id:p.id});
      if (state.siteId!==site || state.proposal?.id!==p.id) return;
      if (result.published) chatEl.append(voteForm(p.id,"Jak hodnotíte plánovanou změnu?"));
      if (result.published) addMessage("assistant","Plánovaná změna byla uložena. Ověřte nasazení v Historii.");
      await reloadProposal();
    } catch (e) {
      if (state.siteId===site && state.proposal?.id===p.id && !p.warned) {
        p.warned=true;
        addMessage("error","Plán se nepodařilo ověřit. "+e.message);
      }
    } finally { checking=false; }
  }
  setInterval(checkPlan,60000);
  document.addEventListener("visibilitychange",checkPlan);

  function renderProposal(p, reviewTarget = null) {
    const el = document.createElement("div");
    el.className = "proposal";
    const title = document.createElement("div");
    title.className = "proposal-title";
    title.textContent = (p.incomplete ? "Nedokončený návrh: " : "Navrhovaná změna: ") + p.message;
    el.appendChild(title);
    const waiting = p.risks?.length && !p.approved;
    if (p.risks?.length) {
      const risk = document.createElement("div");
      risk.className = "risk";
      risk.textContent = (waiting ? "Vyžaduje kontrolu správce" : "Správce schválil tuto verzi") + "\n" + p.risks.join("\n");
      el.append(risk);
    }
    for (const f of p.files || []) {
      const row = document.createElement("div");
      row.className = "proposal-file";
      const b = document.createElement("b");
      b.textContent = f.path;
      row.appendChild(b);
      const st = document.createElement("span");
      st.className = "diffstat";


      if (f.binary) st.append("Příloha");
      if (f.status === "new") st.appendChild(document.createTextNode(" (nový soubor)"));
      if (f.status === "deleted") st.appendChild(document.createTextNode(" (smazat)"));
      if (f.count) st.append(" · Počet náhrad: " + f.count);
      row.appendChild(st);
      if (!p.publishing) {
        if (!f.binary) row.append(comparison(p,f));
        if (/\.(html?|jpe?g|png|gif|webp|avif|ico)$/i.test(f.path)) row.append(visual(p,f.path,f.status));
      }
      el.appendChild(row);
    }
    if (!p.publishing && !p.files.some(f => /\.html?$/i.test(f.path))) el.append(visual(p,"index.html"));

    if (p.incomplete) {
      const note = document.createElement("p");
      note.textContent = (p.remaining || []).join(" ") + " Pokračujte zprávou v chatu.";
      el.appendChild(note);
    }
    const actions = document.createElement("div");
    actions.className = "proposal-actions";
    const status = document.createElement("div");
    status.className = "proposal-status";
    status.setAttribute("role", "status");
    const site = state.siteId;
    function action(label, route) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      if (route === "confirm") btn.className = "confirm";
      btn.addEventListener("click", async () => {
        if (state.busy || site !== state.siteId || (!reviewTarget && state.proposal?.id !== p.id)) return;
        setBusy(true);
        for (const b of actions.children) b.disabled = true;
        status.textContent = "Zpracovávám…";
        try {
          const res = await fetch("/api/" + route, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ site, id: p.id }),
          });
          const data = await res.json();
          if (!res.ok || !(route === "confirm" ? data.committed : data.ok)) throw new Error(problem(data) || "Nepodařilo se ověřit výsledek.");
          if (route === "approve") {
            el.textContent = "Schváleno. Autor ještě musí změnu potvrdit.";
            if (state.proposal?.id === p.id) showProposal({...p,approved:true});
            return;
          }
          showProposal(null);
          if (route === "confirm") {
            addMessage("assistant", "Změna uložena: " + (data.message || p.message) + ".");
            chatEl.append(voteForm(p.id,"Jak hodnotíte uloženou změnu?"));
            scrollDown();
            verifyAndReport(data.commitSha);
          } else addMessage("assistant", "Návrh zamítnut. Web se nezměnil.");
        } catch (err) {
          status.textContent = err.message || "Zkuste to prosím znovu.";
          for (const b of actions.children) b.disabled = false;
        } finally { setBusy(false); }
      });
      actions.appendChild(btn);
    }
    if (reviewTarget) {
      action("Schválit tuto verzi", "approve");
    } else {
      if (!p.publishing) planControls(el,p,waiting);
      if (p.due) {
        status.textContent="Čeká na zveřejnění. Pro změnu času nejdřív zrušte plán.";
      } else if (waiting && !p.incomplete) {
        const refresh = document.createElement("button");
        refresh.type = "button";
        refresh.textContent = "Ověřit schválení";
        refresh.addEventListener("click", reloadProposal);
        actions.append(refresh);
        status.textContent = currentSite()?.admin ? "Schvalování najdete v Historii." : "Požádejte správce o kontrolu v Historii.";
      } else if (!p.incomplete) action(p.publishing ? "Ověřit uložení" : "Potvrdit změnu", "confirm");
      if (!p.publishing) action("Zamítnout", "reject");
    }
    el.append(actions, status);
    (reviewTarget || chatEl).appendChild(el);
    if (!reviewTarget) scrollDown();
  }

  // --- náhled webu + výběr prvku ---
  const previewOverlay = document.getElementById("previewOverlay");
  const previewFrame = document.getElementById("previewFrame");
  const previewPage = document.getElementById("previewPage");
  const previewReload = document.getElementById("previewReload");
  const previewLive = document.getElementById("previewLive");
  const pickBar = document.getElementById("pickBar");
  const pickText = document.getElementById("pickText");
  const pickClear = document.getElementById("pickClear");

  function clearPick() {
    state.picked = null;
    pickBar.hidden = true;
    pickText.textContent = "";
  }
  pickClear.addEventListener("click", clearPick);

  // Kanál je jednorázový a svázaný s konkrétním rámcem, webem a verzí.
  const frames = new WeakMap();
  function previewUrl(path, query) {
    return "/api/preview/" + encodeURIComponent(state.siteId) + "/" +
      path.split("/").map(encodeURIComponent).join("/") + "?" + new URLSearchParams(query);
  }
  function mountFrame(frame, page, query = {}) {
    const channel = crypto.randomUUID();
    frames.set(frame.contentWindow, {frame, page, channel, query, site:state.siteId});
    frame.src = previewUrl(page,query) + "#" + channel;
  }
  window.addEventListener("message", event => {
    const item = frames.get(event.source);
    if (!item || event.origin !== "null" || event.data?.kind !== "preview" ||
        event.data.channel !== item.channel || !event.ports[0] || item.port) return;
    const { frame, query, page, site } = item;
    const port = item.port = event.ports[0];
    const valid = () => frame.isConnected && site === state.siteId && frames.get(frame.contentWindow) === item;
    let count = 0;
    port.onmessage = async ({data}) => {
      if (!valid()) { port.close(); return; }
      if (data?.kind === "asset" && ++count <= 60) {
        const path = data.path;
        let value = "";
        if (typeof path !== "string" || path.length > 512) return;
        try {
          if (/^[\p{L}\p{N}\p{M}._ /-]+\.(css|png|jpe?g|gif|webp|avif|ico|woff2?|ttf)$/iu.test(path) &&
              path.split("/").every(p => p && !p.startsWith("."))) {
            const res = await fetch(previewUrl(path, query), {redirect:"error", credentials:"same-origin"});
            const type = res.headers.get("Content-Type") || "";
            if (res.ok && type.startsWith("text/css")) value = await res.text();
            if (res.ok && /^(image|font)\//.test(type)) value = await readAsDataUrl(await res.blob());
          }
        } catch {}
        if (valid()) port.postMessage({path,value});
      } else if (data?.kind === "pick" && frame === previewFrame && !previewOverlay.hidden &&
          typeof data.snippet === "string" && data.snippet.length <= 180 &&
          typeof data.selector === "string" && data.selector.length <= 300) {
        selectedText=typeof data.plain==="string" && data.plain.length<=3000 ? data.plain : null;
        byId("editText").hidden=!selectedText?.trim();
        state.picked = {snippet:data.snippet, selector:data.selector, page};
        pickText.textContent = "Vybraný prvek: " + data.snippet + " · " + page + " · " + data.selector;
        pickBar.hidden = false;
        previewOverlay.hidden = true;
        input.focus();
      }
    };
  });

  function loadPreview(page) {
    state.previewPage = page;
    mountFrame(previewFrame,page);
  }

  async function openPreview() {
    const site = currentSite();
    if (!site) return;
    previewOverlay.hidden = false;
    frames.delete(previewFrame.contentWindow);
    previewLive.href = site.url;
    previewPage.innerHTML = "";
    previewFrame.src = "about:blank";
    try {
      const res = await fetch("/api/pages?" + siteQuery());
      const data = await res.json();
      if (!res.ok) throw new Error(problem(data) || "Chyba serveru");
      if (site.id !== state.siteId) return;
      const pages = data.pages || [];
      for (const p of pages) {
        const opt = document.createElement("option");
        opt.value = p;
        opt.textContent = p;
        previewPage.appendChild(opt);
      }
      const first = pages.includes("index.html") ? "index.html" : (pages[0] || "index.html");
      previewPage.value = first;
      loadPreview(first);
    } catch (e) {
      previewPage.innerHTML = "<option>Chyba načtení</option>";
    }
  }

  previewPage.addEventListener("change", () => loadPreview(previewPage.value));
  previewReload.addEventListener("click", () => loadPreview(previewPage.value));


  document.getElementById("previewBtn").addEventListener("click", openPreview);
  document.getElementById("previewClose").addEventListener("click", () => { previewOverlay.hidden = true; });
  previewOverlay.addEventListener("click", (e) => { if (e.target === previewOverlay) previewOverlay.hidden = true; });

  // --- dostupné AI modely (health check) ---
  function updateModelOptions(models) {
    if (!Array.isArray(models)) return;
    const selected = prefModel.value || state.prefs.model;
    prefModel.length = 1;
    for (const id of models) prefModel.add(new Option(id, id));
    prefModel.value = models.includes(selected) ? selected : "";
  }

  function healthStatus(e) {
    const now = Date.now();
    if (e.status === "ok" || (e.until && e.until <= now)) return { cls: "ok", text: e.ms ? Math.round(e.ms / 100) / 10 + " s" : "dostupný" };
    if (e.status === "quota") return { cls: "bad", text: "limit" };
    if (e.status === "busy") return { cls: "warn", text: "vytížený" };
    return { cls: "bad", text: "nedostupný" };
  }
  function renderModelRow(e, kind) {
    const row = document.createElement("div");
    row.className = "model-row";
    const name = document.createElement("span");
    name.className = "model-name";
    name.textContent = e.model + (kind === "workers-ai" ? " (Workers AI)" : "");
    row.appendChild(name);
    const st = healthStatus(e);
    const badge = document.createElement("span");
    badge.className = "model-badge " + st.cls;
    badge.textContent = st.text;
    row.appendChild(badge);
    return row;
  }
  async function loadModels() {
    const list = document.getElementById("modelsList");
    const status = document.getElementById("modelsStatus");
    if (!list) return;
    status.textContent = "Načítám…";
    list.innerHTML = "";
    try {
      const res = await fetch("/api/models?" + siteQuery());
      const d = await res.json();
      const h = d.health || {};
      updateModelOptions(d.models);
      renderModels(h, status, list);
    } catch (e) {
      status.textContent = "Stav modelů se nepodařilo načíst.";
    }
  }
  function renderModels(h, status, list) {
    list.innerHTML = "";
    const when = h.checkedAt ? new Date(h.checkedAt).toLocaleString("cs-CZ", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : "zatím neproběhla";
    status.textContent = "Poslední kontrola: " + when;
    for (const e of h.gemini || []) list.appendChild(renderModelRow(e, "gemini"));
    for (const e of h.workersAi || []) list.appendChild(renderModelRow(e, "workers-ai"));
    if (!(h.gemini || []).length && !(h.workersAi || []).length) {
      const p = document.createElement("p");
      p.className = "panel-note";
      p.textContent = "Zatím žádná data – klikni na Zkontrolovat teď.";
      list.appendChild(p);
    }
  }
  const modelsRefreshBtn = document.getElementById("modelsRefresh");
  if (modelsRefreshBtn) {
    modelsRefreshBtn.addEventListener("click", async () => {
      const list = document.getElementById("modelsList");
      const status = document.getElementById("modelsStatus");
      modelsRefreshBtn.disabled = true;
      modelsRefreshBtn.textContent = "Kontroluji…";
      status.textContent = "Zkouším modely…";
      try {
        const res = await fetch("/api/models/refresh", { method: "POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({site:state.siteId}) });
        const d = await res.json();
        if (!res.ok) { status.textContent = problem(d); return; }
        updateModelOptions(d.models);
        renderModels(d.health || {}, status, list);
      } catch (e) {
        status.textContent = "Kontrola se nepovedla.";
      } finally {
        modelsRefreshBtn.disabled = false;
        modelsRefreshBtn.textContent = "Zkontrolovat teď";
      }
    });
  }

  // --- PWA ---
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // --- start ---
  byId("ticketForm").onsubmit=async e=>{
    e.preventDefault();
    if (state.busy) return;
    setBusy(true);
    try {
      const result=await sendAction("ticket",{message:byId("question").value});
      byId("question").value="";
      quickStatus.textContent=result.notified?"Správce dostal upozornění.":"Dotaz je v panelu správce.";
    } catch (error) { quickStatus.textContent=error.message; }
    finally { setBusy(false); }
  };
  byId("month").value=new Date().toISOString().slice(0,7);
  byId("monthForm").onsubmit=async e=>{
    e.preventDefault();
    const id=opening;
    try {
      const r=await fetch("/api/report?"+siteQuery()+"&month="+encodeURIComponent(byId("month").value));
      const data=await r.json();
      if (!r.ok) throw Error(problem(data));
      if (id!==opening) return;
      byId("report").textContent="Uložené změny: "+data.changes+". "+(data.samples?
        "Úspěšné denní kontroly: "+data.up+" z "+data.samples+". Chyby dostupnosti: "+data.errors+". ":"Zatím bez měření dostupnosti. ")+"Tipy pro vyhledávače: "+data.tips.join(" ");
    } catch (err) { if (id===opening) byId("report").textContent=err.message; }
  };
  byId("guideDone").onclick=()=>{
    byId("guide").hidden=true;
    try { localStorage.setItem("guide5","done"); } catch {}
    input.focus();
  };
  byId("showGuide").onclick=()=>{ tools.close(); byId("guide").hidden=false; };
  function connection() { byId("offline").hidden=navigator.onLine; }
  window.addEventListener("online",connection);
  window.addEventListener("offline",connection);
  connection();
  document.querySelector(".attach").onkeydown=e=>{
    if (e.key==="Enter" || e.key===" ") { e.preventDefault(); fileInput.click(); }
  };
  // U původních panelů izolujeme pozadí a vracíme fokus na spouštěcí tlačítko.
  for (const overlay of document.querySelectorAll(".overlay")) {
    let previous;
    new MutationObserver(()=>{
      if (!overlay.hidden) {
        previous=document.activeElement;
        for (const node of document.body.children) if (node!==overlay) node.inert=true;
        overlay.querySelector("button")?.focus();
      } else if (previous) {
        for (const node of document.body.children) node.inert=false;
        previous.focus();
        previous=null;
      }
    }).observe(overlay,{attributes:true,attributeFilter:["hidden"]});
  }

  fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((me) => {
    if (!me) return;
    state.me = me;
    try { byId("guide").hidden=localStorage.getItem("guide5")==="done"; } catch {}
    document.getElementById("manage").hidden = !me.owner;
    if (me.owner && !me.sites.length) return location.assign("/sprava.html");
    if (!me.geminiEnabled) prefProvider.querySelector('[value="gemini"]')?.remove();
    state.prefs = loadPrefs();
    state.eta = me.eta || {};
    userEl.textContent = me.email;
    const sites = me.sites || [];
    if (sites.length > 1) {
      siteSelectEl.innerHTML = "";
      for (const s of sites) {
        const opt = document.createElement("option");
        opt.value = s.id;
        opt.textContent = s.name;
        siteSelectEl.appendChild(opt);
      }
      siteSelectEl.hidden = false;
      siteSelectEl.addEventListener("change", () => setSite(siteSelectEl.value, true));
    }
    let saved = null;
    try { saved = localStorage.getItem(siteStorageKey()); } catch (e) {}
    const initial = sites.some((s) => s.id === saved) ? saved : (sites[0] ? sites[0].id : null);
    if (initial) { setSite(initial, false); receivePhoto(); }
  }).catch(() => {});
})();
