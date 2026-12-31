/* Shared Supabase Cloud Sync for Daily English Expressions */
(function () {
  const SUPABASE_URL = "https://lkpydeijheotwxjoartu.supabase.co";
  const SUPABASE_KEY = "sb_publishable__jqbsyWjoU1hrH1HvtUkLw_ym80ar6h";
  const SESSION_KEY = "english_study_sb_session_v1";
  const PRACTICE_KEY = "english_study_practice_counts_v1";
  const SCORE_KEY = "english_study_test_scores_v1";
  const DEFAULT_EMAIL = "seungkukp@gmail.com";

  function readJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || "null") || fallback; }
    catch (_) { return fallback; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  function getSession() {
    return readJSON(SESSION_KEY, null);
  }
  function setSession(s) {
    if (!s) localStorage.removeItem(SESSION_KEY);
    else writeJSON(SESSION_KEY, s);
  }

  function notifyUI(statusText, isError) {
    window.dispatchEvent(new CustomEvent("study-sync-updated", {
      detail: { status: statusText || "", isError: !!isError }
    }));
  }

  async function refreshSessionIfNeeded(force) {
    const sess = getSession();
    if (!sess || !sess.refresh_token) return null;
    const now = Math.floor(Date.now() / 1000);
    if (!force && sess.expires_at && sess.expires_at - 60 > now) return sess;

    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { "apikey": SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: sess.refresh_token })
    });
    if (!res.ok) {
      setSession(null);
      notifyUI("Session expired — please sign in again.", true);
      return null;
    }
    const data = await res.json();
    const updated = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user_id: data.user && data.user.id,
      email: (data.user && data.user.email) || sess.email
    };
    setSession(updated);
    return updated;
  }

  async function authFetch(path, options, retry401) {
    const sess = await refreshSessionIfNeeded(false);
    if (!sess) return null;
    const headers = Object.assign({
      "apikey": SUPABASE_KEY,
      "Authorization": `Bearer ${sess.access_token}`
    }, (options && options.headers) || {});
    const res = await fetch(`${SUPABASE_URL}${path}`, Object.assign({}, options, { headers }));
    if (res.status === 401 && retry401 !== false) {
      const refreshed = await refreshSessionIfNeeded(true);
      if (!refreshed) return null;
      return authFetch(path, options, false);
    }
    return res;
  }

  function mergePracticeCounts(localMap, cloudMap) {
    const out = Object.assign({}, cloudMap || {});
    Object.keys(localMap || {}).forEach(k => {
      const lv = Number(localMap[k]) || 0;
      const cv = Number(out[k]) || 0;
      out[k] = Math.max(lv, cv);
    });
    return out;
  }

  function mergeTestScores(localMap, cloudMap) {
    const out = {};
    const keys = new Set([...Object.keys(localMap || {}), ...Object.keys(cloudMap || {})]);
    keys.forEach(tid => {
      const combined = [...(localMap && localMap[tid] ? localMap[tid] : []), ...(cloudMap && cloudMap[tid] ? cloudMap[tid] : [])];
      const seen = new Set();
      const deduped = [];
      combined.forEach(r => {
        if (!r) return;
        const sig = `${r.date}|${r.score}|${r.total}|${r.part1}|${r.part2}`;
        if (!seen.has(sig)) {
          seen.add(sig);
          deduped.push(r);
        }
      });
      deduped.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      out[tid] = deduped.slice(0, 20);
    });
    return out;
  }

  async function pushState() {
    const sess = await refreshSessionIfNeeded(false);
    if (!sess || !sess.user_id) return false;
    notifyUI("☁️ Syncing…", false);
    const body = {
      user_id: sess.user_id,
      practice_counts: readJSON(PRACTICE_KEY, {}),
      test_scores: readJSON(SCORE_KEY, {}),
      updated_at: new Date().toISOString()
    };
    const res = await authFetch("/rest/v1/user_study_state?on_conflict=user_id", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify(body)
    });
    if (res && res.ok) {
      notifyUI("☁️ Synced", false);
      return true;
    }
    notifyUI("Sync failed — saved locally.", true);
    return false;
  }

  async function pullAndMerge() {
    const sess = await refreshSessionIfNeeded(false);
    if (!sess || !sess.user_id) return false;
    notifyUI("☁️ Syncing…", false);
    const res = await authFetch(
      `/rest/v1/user_study_state?select=practice_counts,test_scores&user_id=eq.${encodeURIComponent(sess.user_id)}`,
      { method: "GET" }
    );
    if (!res || !res.ok) {
      notifyUI("Could not load cloud data.", true);
      return false;
    }
    const rows = await res.json();
    const localCounts = readJSON(PRACTICE_KEY, {});
    const localScores = readJSON(SCORE_KEY, {});
    if (Array.isArray(rows) && rows.length > 0) {
      const cloudCounts = rows[0].practice_counts || {};
      const cloudScores = rows[0].test_scores || {};
      const mergedCounts = mergePracticeCounts(localCounts, cloudCounts);
      const mergedScores = mergeTestScores(localScores, cloudScores);
      writeJSON(PRACTICE_KEY, mergedCounts);
      writeJSON(SCORE_KEY, mergedScores);
      const changed = JSON.stringify(mergedCounts) !== JSON.stringify(cloudCounts) ||
                      JSON.stringify(mergedScores) !== JSON.stringify(cloudScores);
      notifyUI("☁️ Synced", false);
      if (changed) await pushState();
    } else {
      notifyUI("☁️ Synced", false);
      if (Object.keys(localCounts).length > 0 || Object.keys(localScores).length > 0) {
        await pushState();
      }
    }
    return true;
  }

  async function signUp(email, password) {
    const redirectTo = encodeURIComponent(window.location.origin + window.location.pathname);
    const res = await fetch(`${SUPABASE_URL}/auth/v1/signup?redirect_to=${redirectTo}`, {
      method: "POST",
      headers: { "apikey": SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim(), password })
    });
    const data = await res.json();
    if (!res.ok) {
      return { ok: false, message: data.msg || data.error_description || data.error || "Sign-up failed." };
    }
    if (data.access_token) {
      setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
        user_id: data.user && data.user.id,
        email: (data.user && data.user.email) || email.trim()
      });
      await pullAndMerge();
      return { ok: true, message: "Account created and synced!" };
    }
    return { ok: true, needsConfirm: true, message: "Confirmation email sent! Open your email, tap the confirm link, then come back and tap Sign In." };
  }

  async function signIn(email, password) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "apikey": SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim(), password })
    });
    const data = await res.json();
    if (!res.ok) {
      return { ok: false, message: data.msg || data.error_description || data.error || "Sign-in failed." };
    }
    setSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user_id: data.user && data.user.id,
      email: (data.user && data.user.email) || email.trim()
    });
    await pullAndMerge();
    return { ok: true, message: "Signed in and synced!" };
  }

  function signOut() {
    setSession(null);
    notifyUI("Signed out (local data kept).", false);
  }

  function mountFullBar(el) {
    if (!el) return;
    let lastMsg = "";
    let lastErr = false;

    function draw() {
      const sess = getSession();
      if (sess && sess.user_id) {
        el.innerHTML = `
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
            <div style="font-size:13px;">
              <strong>☁️ Cloud Sync On</strong>
              <span style="opacity:.75;margin-left:6px;">${sess.email || ""}</span>
              ${lastMsg ? `<span style="margin-left:8px;font-size:12px;opacity:.85;">${lastMsg}</span>` : ""}
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn" id="syncNowBtn">↻ Sync Now</button>
              <button type="button" class="btn" id="syncOutBtn">Sign Out</button>
            </div>
          </div>
        `;
        el.querySelector("#syncNowBtn").onclick = () => pullAndMerge();
        el.querySelector("#syncOutBtn").onclick = () => { lastMsg = ""; signOut(); draw(); };
      } else {
        el.innerHTML = `
          <div style="display:grid;gap:8px;">
            <div style="font-size:13px;font-weight:700;">☁️ Cloud Sync (Across Mac, PC & iPhone)</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
              <input id="syncEmail" type="email" value="${DEFAULT_EMAIL}" placeholder="Email" style="flex:1;min-width:170px;padding:7px 10px;border-radius:7px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:13px;" />
              <input id="syncPass" type="password" placeholder="Passcode (6+ chars)" style="flex:1;min-width:140px;padding:7px 10px;border-radius:7px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:13px;" />
              <button type="button" class="btn" id="syncInBtn" style="background:var(--primary);border-color:var(--primary);color:#fff;">Sign In</button>
              <button type="button" class="btn" id="syncUpBtn">First-Time Sign Up</button>
            </div>
            <div id="syncMsg" style="font-size:12px;color:${lastErr ? "#ef4444" : "var(--muted)"};">${lastMsg || "Sign up once with a passcode (6+ characters), then sign in on any device to sync counts & test scores."}</div>
          </div>
        `;
        const emailInp = el.querySelector("#syncEmail");
        const passInp = el.querySelector("#syncPass");
        const setMsg = (m, err) => { lastMsg = m; lastErr = !!err; const box = el.querySelector("#syncMsg"); if (box) { box.textContent = m; box.style.color = err ? "#ef4444" : "var(--muted)"; } };
        el.querySelector("#syncInBtn").onclick = async () => {
          if (passInp.value.length < 6) { setMsg("Please enter a passcode (at least 6 characters).", true); return; }
          setMsg("Signing in…", false);
          const r = await signIn(emailInp.value, passInp.value);
          setMsg(r.message, !r.ok);
          if (r.ok) draw();
        };
        el.querySelector("#syncUpBtn").onclick = async () => {
          if (passInp.value.length < 6) { setMsg("Please choose a passcode (at least 6 characters).", true); return; }
          setMsg("Creating account…", false);
          const r = await signUp(emailInp.value, passInp.value);
          setMsg(r.message, !r.ok);
          if (r.ok && !r.needsConfirm) draw();
        };
      }
    }

    window.addEventListener("study-sync-updated", (e) => {
      if (e.detail && e.detail.status) {
        lastMsg = e.detail.status;
        lastErr = !!e.detail.isError;
      }
      draw();
    });
    draw();
    if (getSession()) pullAndMerge();
  }

  function mountMiniBadge(el) {
    if (!el) return;
    function draw(msg) {
      const sess = getSession();
      if (sess && sess.user_id) {
        el.textContent = msg || "☁️ Cloud Synced";
        el.style.opacity = "0.9";
      } else {
        el.innerHTML = `<a href="index.html" style="color:inherit;text-decoration:underline;">☁️ Enable Cloud Sync on Home</a>`;
      }
    }
    window.addEventListener("study-sync-updated", (e) => draw(e.detail && e.detail.status));
    draw();
    if (getSession()) pullAndMerge();
  }

  window.StudySync = {
    getSession,
    pullAndMerge,
    pushState,
    signIn,
    signUp,
    signOut,
    mountFullBar,
    mountMiniBadge
  };
})();
