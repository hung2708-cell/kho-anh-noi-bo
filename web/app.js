/* =========================================================================
   KHO ẢNH NỘI BỘ — MOBILE-FIRST PWA + OWL LOGIN + 60FPS 3D ARC + GDRIVE
   ========================================================================= */

(function () {
  'use strict';

  const state = {
    user: null,
    driveReady: false,
    latestRefreshToken: '',
    photos: [],
    activeIndex: 0,
    scrollPos: 0,
    targetPos: 0,
    velocity: 0,
    isDragging: false,
    dragMoved: false,
    dragStartX: 0,
    dragStartY: 0,
    dragStartPos: 0,
    lastPointerX: 0,
    lastPointerTime: 0,
    lightboxOpen: false,
    lightboxIndex: 0,
    gridFilterCat: 'ALL',
    cardEls: [],
    selectedFiles: [],
    deferredInstallPrompt: null,
  };

  const el = (id) => document.getElementById(id);

  // =========================================================================
  // PWA REGISTRATION & INSTALL FLOW (ANDROID ONE-TAP + IPHONE SAFARI GUIDE)
  // =========================================================================
  function isRunningStandalone() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  }

  function initPWA() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      });
    }

    const updateInstallButtons = () => {
      const standalone = isRunningStandalone();
      const canNativePrompt = !!state.deferredInstallPrompt && !standalone;
      el('authInstallBtn')?.classList.toggle('hidden', !canNativePrompt);
      el('installPwaTopBtn')?.classList.toggle('hidden', standalone);

      const mobLbl = el('mobInstallLabel');
      if (mobLbl) {
        mobLbl.textContent = standalone ? 'Đã cài' : 'Cài App';
      }
    };

    updateInstallButtons();

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      updateInstallButtons();
    });

    window.addEventListener('appinstalled', () => {
      state.deferredInstallPrompt = null;
      el('pwaInstallModal')?.classList.add('hidden');
      updateInstallButtons();
      showToast('🎉 Đã cài ứng dụng Kho Ảnh ra màn hình chính!');
    });

    const openInstallFlow = async () => {
      if (state.deferredInstallPrompt) {
        state.deferredInstallPrompt.prompt();
        const choice = await state.deferredInstallPrompt.userChoice.catch(() => null);
        if (choice && choice.outcome === 'accepted') {
          state.deferredInstallPrompt = null;
        }
        return;
      }

      // Show friendly modal guide (especially for iOS Safari / already installed)
      const standalone = isRunningStandalone();
      el('pwaAlreadyInstalledBox')?.classList.toggle('hidden', !standalone);
      el('pwaIosGuideBox')?.classList.toggle('hidden', standalone);
      el('pwaNativePromptBox')?.classList.toggle('hidden', !state.deferredInstallPrompt || standalone);
      el('pwaInstallModal')?.classList.remove('hidden');
    };

    el('authInstallBtn')?.addEventListener('click', openInstallFlow);
    el('installPwaTopBtn')?.addEventListener('click', openInstallFlow);
    el('mobNavInstallBtn')?.addEventListener('click', openInstallFlow);
    el('triggerNativeInstallBtn')?.addEventListener('click', openInstallFlow);
  }

  // =========================================================================
  // THEME ENGINE (SYNCHRONIZED DAY/NIGHT + MOBILE STATUS BAR META COLOR)
  // =========================================================================
  let syncAuthThemeHooks = null;

  function initTheme() {
    const saved = localStorage.getItem('vault_theme') || 'dark';
    applyTheme(saved);

    el('authThemeToggle')?.addEventListener('click', toggleTheme);
    el('galleryThemeToggle')?.addEventListener('click', toggleTheme);
    el('mobileThemeTopBtn')?.addEventListener('click', toggleTheme);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('vault_theme', theme);
    const lbl = el('authThemeLabel');
    if (lbl) {
      lbl.textContent = theme === 'dark' ? 'Ban đêm' : 'Ban ngày';
    }
    const metaTheme = el('metaThemeColor');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#091318' : '#b8dbe6');
    }
    if (typeof syncAuthThemeHooks === 'function') {
      syncAuthThemeHooks(theme);
    }
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  }

  // =========================================================================
  // THEME-SYNCED CONFIRM & PROMPT DIALOG (REPLACES NATIVE BROWSER POPUPS)
  // =========================================================================
  let activeConfirmResolver = null;

  function openThemeDialog({
    title = 'Xác nhận thao tác',
    message = '',
    confirmText = 'Xác nhận',
    cancelText = 'Hủy bỏ',
    danger = true,
    photo = null,
    promptPlaceholder = '',
  }) {
    return new Promise((resolve) => {
      const modal = el('confirmDialogModal');
      const titleEl = el('confirmDialogTitle');
      const msgEl = el('confirmDialogMessage');
      const acceptBtn = el('confirmAcceptBtn');
      const cancelBtn = el('confirmCancelBtn');
      const closeBtn = el('confirmDialogCloseBtn');
      const previewWrap = el('confirmPreviewWrap');
      const promptWrap = el('confirmPromptWrap');
      const promptInput = el('confirmPromptInput');

      titleEl.textContent = title;
      msgEl.textContent = message;
      acceptBtn.textContent = confirmText;
      cancelBtn.textContent = cancelText;
      acceptBtn.className = danger ? 'btn-danger-solid' : 'btn-teal-solid';

      if (photo) {
        el('confirmPreviewImg').src = photo.image_url;
        el('confirmPreviewTitle').textContent = photo.title || 'Ảnh kho chung';
        el('confirmPreviewSub').textContent = photo.category || 'KHO ẢNH CHUNG';
        previewWrap.classList.remove('hidden');
      } else {
        previewWrap.classList.add('hidden');
      }

      const isPrompt = !!promptPlaceholder;
      if (isPrompt) {
        promptInput.value = '';
        promptInput.placeholder = promptPlaceholder;
        promptWrap.classList.remove('hidden');
      } else {
        promptWrap.classList.add('hidden');
      }

      modal.classList.remove('hidden');
      if (isPrompt) {
        setTimeout(() => promptInput.focus(), 60);
      }

      const finish = (accepted) => {
        modal.classList.add('hidden');
        acceptBtn.onclick = null;
        cancelBtn.onclick = null;
        closeBtn.onclick = null;
        modal.onclick = null;
        promptInput.onkeydown = null;
        activeConfirmResolver = null;
        if (!accepted) {
          resolve(isPrompt ? null : false);
        } else {
          resolve(isPrompt ? promptInput.value : true);
        }
      };

      activeConfirmResolver = finish;
      acceptBtn.onclick = () => finish(true);
      cancelBtn.onclick = () => finish(false);
      closeBtn.onclick = () => finish(false);
      modal.onclick = (ev) => {
        if (ev.target === modal) finish(false);
      };
      if (isPrompt) {
        promptInput.onkeydown = (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            finish(true);
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            finish(false);
          }
        };
      }
    });
  }

  // =========================================================================
  // TOAST HELPER
  // =========================================================================
  function showToast(msg, isError = false) {
    const box = el('toastContainer');
    const item = document.createElement('div');
    item.className = 'toast-item' + (isError ? ' error' : '');
    item.textContent = msg;
    box.appendChild(item);
    setTimeout(() => {
      item.style.opacity = '0';
      item.style.transform = 'translateY(-8px)';
      item.style.transition = 'all 0.25s ease';
      setTimeout(() => item.remove(), 260);
    }, 3800);
  }

  // =========================================================================
  // API FETCH HELPER (SESSION COOKIE + SESSIONSTORAGE TOKEN + RENDER WAKE RETRY)
  // =========================================================================
  const SESSION_STORAGE_KEY = 'vault_auth_token_v2';

  function getSavedToken() {
    try {
      return sessionStorage.getItem(SESSION_STORAGE_KEY) || '';
    } catch (_) {
      return '';
    }
  }

  function saveAuthToken(tok) {
    try {
      if (tok) sessionStorage.setItem(SESSION_STORAGE_KEY, tok);
    } catch (_) {}
  }

  function clearAuthToken() {
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (_) {}
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (_) {}
  }

  async function apiJSON(url, options = {}) {
    const savedTok = getSavedToken();
    const mergedHeaders = Object.assign(
      { 'Content-Type': 'application/json' },
      savedTok ? { Authorization: `Bearer ${savedTok}` } : {},
      options.headers || {}
    );
    const opts = Object.assign({}, options, {
      headers: mergedHeaders,
      credentials: 'same-origin',
    });

    let resp = null;
    // Automatically retry up to 3 times if Render Free container is waking up (HTTP 502 / 503 / 504 or transient network wakeup)
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        resp = await fetch(url, opts);
        if (resp.status !== 502 && resp.status !== 503 && resp.status !== 504) {
          break;
        }
      } catch (netErr) {
        if (attempt === 2) throw new Error('Máy chủ đang khởi động lại, vui lòng thử lại sau vài giây.');
      }
      await new Promise((r) => setTimeout(r, (attempt + 1) * 2500));
    }

    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401 && url !== '/api/auth/login' && url !== '/api/auth/me') {
      clearAuthToken();
      if (state.user) {
        state.user = null;
        el('galleryView')?.classList.add('hidden');
        el('authView')?.classList.remove('hidden');
      }
    }
    if (!resp.ok) {
      throw new Error(data.error || `Lỗi kết nối (${resp.status})`);
    }
    if (data && data.token) {
      saveAuthToken(data.token);
    }
    return data;
  }

  // =========================================================================
  // 1. INTERACTIVE FLASHLIGHT BEAM + PASSWORD SPOTLIGHT + NIGHT OWL MASCOT
  //    (Chuẩn theo video Man hinh dang nhap.mp4)
  // =========================================================================
  function initOwlMascot() {
    const authView = el('authView');
    const authCard = el('authCard');
    const owl = el('interactiveOwl');
    const pupilL = el('owlPupilLeft');
    const pupilR = el('owlPupilRight');
    const emailInput = el('loginEmail');
    const pwdInput = el('loginPassword');
    const pwdGroup = el('passwordFieldGroup');
    const pwdDotsLayer = el('pwdDotsLayer');
    const pwdPlainLayer = el('pwdPlainLayer');
    const togglePwdBtn = el('togglePwdBtn');
    const flashlightPivot = el('flashlightPivot');
    const dayEyeClosedIcon = el('dayEyeClosedIcon');
    const beamGroup = el('beamTransformGroup');
    const beamOverlay = el('flashlightBeamOverlay');

    if (!authCard || !owl || !emailInput || !pwdInput || !togglePwdBtn) return;

    const CONE_HALF_RAD = (11.2 * Math.PI) / 180; // nửa góc mở chùm đèn pin (~11.2 độ)
    let isEmailFocused = false;
    let isBeamOnOwl = false;
    let isRegisterTab = false;
    let targetAngleDeg = 12; // góc xoay tính theo mốc đèn pin hướng sang trái (180 độ chuẩn)
    let currentAngleDeg = 12;
    let lastPointerClientX = null;
    let lastPointerClientY = null;

    function isNightMode() {
      return (document.documentElement.getAttribute('data-theme') || 'dark') === 'dark';
    }

    function lookAtRatio(ratioX, ratioY) {
      const dx = Math.max(-4.5, Math.min(4.5, ratioX * 4.2));
      const dy = Math.max(-3.0, Math.min(4.2, ratioY));
      pupilL.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`;
      pupilR.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`;
    }

    function updateOwlVisibility() {
      if (!isNightMode() || isRegisterTab) {
        owl.classList.remove('owl-visible', 'owl-lit');
        return;
      }
      const shouldShow = isEmailFocused || isBeamOnOwl;
      owl.classList.toggle('owl-visible', shouldShow);
      owl.classList.toggle('owl-lit', isBeamOnOwl);
    }

    // Đồng bộ chuỗi dấu chấm ••• và chữ thật của ô mật khẩu + vị trí cuộn ngang
    function syncPasswordMirrorText() {
      const val = pwdInput.value || '';
      const nightActive = isNightMode() && !isRegisterTab && val.length > 0;

      if (!nightActive) {
        pwdGroup.classList.remove('spotlight-ready');
        pwdDotsLayer.textContent = '';
        pwdPlainLayer.textContent = '';
        return;
      }

      pwdDotsLayer.textContent = '•'.repeat(val.length);
      pwdPlainLayer.textContent = val;
      const scLeft = pwdInput.scrollLeft || 0;
      pwdDotsLayer.style.transform = `translate(${-scLeft}px, -50%)`;
      pwdPlainLayer.style.transform = `translate(${-scLeft}px, -50%)`;
      pwdGroup.classList.add('spotlight-ready');
    }

    // Tính dải sáng cắt qua dòng mật khẩu và kiểm tra xem tia đèn có chiếu trúng Chú Cú không
    function updateBeamGeometry() {
      if (!isNightMode() || isRegisterTab) {
        authCard.classList.add('beam-hidden');
        pwdGroup.classList.remove('spotlight-ready');
        updateOwlVisibility();
        return;
      }

      authCard.classList.remove('beam-hidden');
      const cardRect = authCard.getBoundingClientRect();
      const btnRect = togglePwdBtn.getBoundingClientRect();
      if (cardRect.width === 0 || btnRect.width === 0) return;

      // Tâm phát sáng tại đầu đèn pin bên trong ô mật khẩu
      const lampClientX = btnRect.left + btnRect.width * 0.42;
      const lampClientY = btnRect.top + btnRect.height * 0.5;
      const originX = lampClientX - cardRect.left;
      const originY = lampClientY - cardRect.top;

      // Xoay cả icon đèn pin và chùm sáng SVG quanh cùng một tâm (0 độ = hướng thẳng sang trái)
      flashlightPivot.style.transform = `rotate(${currentAngleDeg.toFixed(2)}deg)`;
      if (beamGroup) {
        beamGroup.setAttribute(
          'transform',
          `translate(${originX.toFixed(1)}, ${originY.toFixed(1)}) rotate(${currentAngleDeg.toFixed(2)})`
        );
      }

      // Vector trục tia sáng trong mặt phẳng màn hình (góc tuyệt đối = 180° + currentAngleDeg)
      const worldRad = Math.PI + (currentAngleDeg * Math.PI) / 180;
      const dirX = Math.cos(worldRad);
      const dirY = Math.sin(worldRad);

      // 1) Kiểm tra tia sáng có rọi trúng vị trí Chú Cú ở mép trên ô Email hay không
      const emailRect = emailInput.getBoundingClientRect();
      const owlTargetX = emailRect.left + 38;
      const owlTargetY = emailRect.top - 26;
      const vxOwl = owlTargetX - lampClientX;
      const vyOwl = owlTargetY - lampClientY;
      const distOwl = Math.hypot(vxOwl, vyOwl);
      if (distOwl > 10) {
        const dotOwl = (vxOwl * dirX + vyOwl * dirY) / distOwl;
        const angleToOwl = Math.acos(Math.max(-1, Math.min(1, dotOwl)));
        isBeamOnOwl = angleToOwl <= CONE_HALF_RAD * 1.18;
      } else {
        isBeamOnOwl = false;
      }
      updateOwlVisibility();

      // 2) Tính đoạn [revealStart, revealEnd] nơi hình nón ánh sáng phủ lên dòng chữ mật khẩu
      syncPasswordMirrorText();
      const mirrorEl = el('pwdSpotlightMirror');
      if (mirrorEl && pwdGroup.classList.contains('spotlight-ready')) {
        const mRect = mirrorEl.getBoundingClientRect();
        const textCenterY = mRect.top + mRect.height * 0.5;
        const width = Math.max(1, mRect.width);

        // Chấm mẫu dọc theo chiều ngang ô mật khẩu để tìm đoạn nằm trong nón ánh sáng (chính xác tuyệt đối cho mọi góc nghiêng)
        const SAMPLES = 36;
        let firstHit = -1;
        let lastHit = -1;
        for (let i = 0; i <= SAMPLES; i++) {
          const ratio = i / SAMPLES;
          const px = mRect.left + ratio * width;
          const dx = px - lampClientX;
          const dy = textCenterY - lampClientY;
          const dist = Math.hypot(dx, dy);
          if (dist < 4) continue;
          // Độ lệch vuông góc từ điểm chữ tới trục chính của tia đèn
          const along = dx * dirX + dy * dirY;
          if (along <= 0) continue;
          const perp = Math.abs(dx * -dirY + dy * dirX);
          const coneRadiusAtDist = along * Math.tan(CONE_HALF_RAD) + 7;
          if (perp <= coneRadiusAtDist) {
            if (firstHit < 0) firstHit = ratio;
            lastHit = ratio;
          }
        }

        if (firstHit >= 0 && lastHit >= firstHit) {
          // Khi con trỏ chuột rọi trực tiếp lên ô mật khẩu, giới hạn độ sâu tia sáng đến quanh vị trí con trỏ
          // để tạo hiệu ứng "quét đèn tới đâu chữ lộ ra tới đó" giống hệt giây 2.2s -> 2.8s trong video!
          if (
            lastPointerClientX !== null &&
            lastPointerClientY !== null &&
            lastPointerClientY >= mRect.top - 26 &&
            lastPointerClientY <= mRect.bottom + 26
          ) {
            const cursorRatio = Math.max(0, Math.min(1, (lastPointerClientX - mRect.left - 22) / width));
            firstHit = Math.max(firstHit, cursorRatio);
          }
          const startPct = Math.max(0, firstHit * 100);
          const endPct = Math.min(100, Math.max(startPct, lastHit * 100 + 3));
          pwdGroup.style.setProperty('--reveal-start', `${startPct.toFixed(1)}%`);
          pwdGroup.style.setProperty('--reveal-end', `${endPct.toFixed(1)}%`);
        } else {
          pwdGroup.style.setProperty('--reveal-start', '105%');
          pwdGroup.style.setProperty('--reveal-end', '105%');
        }
      }
    }

    // Vòng lặp nội suy mượt 60fps cho góc xoay đèn pin
    function animateFlashlightLoop() {
      const diff = targetAngleDeg - currentAngleDeg;
      if (Math.abs(diff) > 0.04) {
        currentAngleDeg += diff * 0.24;
        updateBeamGeometry();
      }
      requestAnimationFrame(animateFlashlightLoop);
    }

    function updateAimFromPointer(clientX, clientY) {
      lastPointerClientX = clientX;
      lastPointerClientY = clientY;
      if (!isNightMode() || isRegisterTab) return;

      const btnRect = togglePwdBtn.getBoundingClientRect();
      const lampX = btnRect.left + btnRect.width * 0.42;
      const lampY = btnRect.top + btnRect.height * 0.5;
      const dx = clientX - lampX;
      const dy = clientY - lampY;

      if (Math.hypot(dx, dy) > 8) {
        // Quy đổi góc sang hệ quy chiếu mặc định 180° (chiếu sang trái): [-72°, +65°] để không bị quay ngược ra sau cán đèn
        let deg = (Math.atan2(dy, dx) * 180) / Math.PI - 180;
        while (deg <= -180) deg += 360;
        while (deg > 180) deg -= 360;
        targetAngleDeg = Math.max(-68, Math.min(62, deg));
      }

      updateBeamGeometry();

      // Đồng tử cú mèo liếc theo con trỏ chuột khi cú đang xuất hiện
      if (!isEmailFocused && (isBeamOnOwl || owl.classList.contains('owl-visible'))) {
        const owlRect = owl.getBoundingClientRect();
        const rx = (clientX - (owlRect.left + owlRect.width / 2)) / 240;
        const ry = (clientY - (owlRect.top + owlRect.height / 2)) / 180;
        lookAtRatio(rx, ry * 2.5);
      }
    }

    function trackEmailCaret() {
      if (!isEmailFocused) return;
      const len = (emailInput.value || '').length;
      const ratio = Math.min(1, len / 26) * 1.7 - 0.8;
      lookAtRatio(ratio, 3.4);
    }

    emailInput.addEventListener('focus', () => {
      isEmailFocused = true;
      updateOwlVisibility();
      trackEmailCaret();
    });
    emailInput.addEventListener('input', trackEmailCaret);
    emailInput.addEventListener('keyup', trackEmailCaret);
    emailInput.addEventListener('click', trackEmailCaret);
    emailInput.addEventListener('blur', () => {
      isEmailFocused = false;
      lookAtRatio(0, 0);
      updateOwlVisibility();
    });

    pwdInput.addEventListener('input', () => {
      syncPasswordMirrorText();
      updateBeamGeometry();
    });
    pwdInput.addEventListener('scroll', syncPasswordMirrorText);
    pwdInput.addEventListener('keyup', syncPasswordMirrorText);
    pwdInput.addEventListener('focus', () => {
      // Khi chạm/click vào ô mật khẩu (đặc biệt trên điện thoại), hạ đèn pin soi ngang qua ô mật khẩu
      if (lastPointerClientX === null) {
        targetAngleDeg = 0;
      }
      syncPasswordMirrorText();
      updateBeamGeometry();
    });

    // Nhấn vào icon Đèn Pin (Ban đêm) -> Bật sáng cả khung cảnh lên Ban ngày (Mặt trăng lặn, Mặt trời mọc, icon chuyển thành Con mắt gạch chéo)
    // Nhấn vào icon Con mắt gạch chéo (Ban ngày) -> Tắt đèn trở về Ban đêm và bật lại chùm đèn pin!
    togglePwdBtn.addEventListener('click', () => {
      pwdInput.type = 'password';
      toggleTheme();
    });

    syncAuthThemeHooks = (theme) => {
      const night = theme === 'dark';
      flashlightPivot.classList.toggle('hidden', !night);
      dayEyeClosedIcon.classList.toggle('hidden', night);
      if (beamOverlay) {
        beamOverlay.classList.toggle('hidden', !night || isRegisterTab);
      }
      pwdInput.type = 'password';
      syncPasswordMirrorText();
      updateBeamGeometry();
      updateOwlVisibility();
    };

    // Cho phép form Đăng ký ẩn đèn pin để gọn gàng, quay lại Đăng nhập thì bật lại
    window.__setAuthRegisterTab = (inRegister) => {
      isRegisterTab = !!inRegister;
      if (beamOverlay) {
        beamOverlay.classList.toggle('hidden', !isNightMode() || isRegisterTab);
      }
      syncPasswordMirrorText();
      updateBeamGeometry();
      updateOwlVisibility();
    };

    authView.addEventListener('pointermove', (e) => {
      updateAimFromPointer(e.clientX, e.clientY);
    });

    authView.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches && e.touches[0]) {
          updateAimFromPointer(e.touches[0].clientX, e.touches[0].clientY);
        }
      },
      { passive: true }
    );

    window.addEventListener('resize', () => {
      updateBeamGeometry();
    });

    // Nút đóng X góc trên phải thẻ đăng nhập: xóa nhanh dữ liệu đang nhập & đưa về mặc định
    el('authCardCloseBtn')?.addEventListener('click', () => {
      if (!el('registerForm')?.classList.contains('hidden')) {
        el('switchToLoginBtn')?.click();
        return;
      }
      el('loginForm')?.reset();
      el('authErrorBox')?.classList.add('hidden');
      syncPasswordMirrorText();
      targetAngleDeg = 12;
      updateBeamGeometry();
    });

    // Chớp mắt tự nhiên cho chú cú đêm
    setInterval(() => {
      if (!owl.classList.contains('owl-visible')) return;
      owl.classList.add('blinking');
      setTimeout(() => owl.classList.remove('blinking'), 160);
    }, 4200);

    // Khởi tạo trạng thái ban đầu đồng bộ với theme hiện hành
    syncAuthThemeHooks(document.documentElement.getAttribute('data-theme') || 'dark');
    requestAnimationFrame(() => {
      updateBeamGeometry();
      animateFlashlightLoop();
    });
  }

  // =========================================================================
  // AUTHENTICATION FLOW
  // =========================================================================
  function initAuthForms() {
    const loginForm = el('loginForm');
    const registerForm = el('registerForm');
    const authHeading = el('authHeading');
    const authErrorBox = el('authErrorBox');
    const regFeedbackBox = el('regFeedbackBox');

    el('switchToRegisterBtn').addEventListener('click', () => {
      loginForm.classList.add('hidden');
      registerForm.classList.remove('hidden');
      authHeading.textContent = 'Đăng ký thành viên';
      authErrorBox.classList.add('hidden');
      if (typeof window.__setAuthRegisterTab === 'function') {
        window.__setAuthRegisterTab(true);
      }
    });

    el('switchToLoginBtn').addEventListener('click', () => {
      registerForm.classList.add('hidden');
      loginForm.classList.remove('hidden');
      authHeading.textContent = 'Đăng nhập';
      regFeedbackBox.classList.add('hidden');
      if (typeof window.__setAuthRegisterTab === 'function') {
        window.__setAuthRegisterTab(false);
      }
    });

    el('forgotHintBtn').addEventListener('click', () => {
      showToast('Vui lòng liên hệ Quản trị viên (Admin) để được cấp lại mật khẩu nhé!');
    });

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      authErrorBox.classList.add('hidden');
      const btn = el('loginSubmitBtn');
      btn.disabled = true;

      try {
        const res = await apiJSON('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: el('loginEmail').value.trim(),
            password: el('loginPassword').value,
          }),
        });
        if (res.token) saveAuthToken(res.token);
        state.user = res.user;
        el('loginPassword').value = '';
        await enterGallery();
      } catch (err) {
        authErrorBox.textContent = err.message;
        authErrorBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      regFeedbackBox.classList.add('hidden');
      regFeedbackBox.classList.remove('success');
      const btn = el('regSubmitBtn');
      btn.disabled = true;

      try {
        const res = await apiJSON('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            display_name: el('regName').value.trim(),
            email: el('regEmail').value.trim(),
            password: el('regPassword').value,
          }),
        });
        regFeedbackBox.textContent = res.message;
        regFeedbackBox.classList.add('success');
        regFeedbackBox.classList.remove('hidden');
        registerForm.reset();
      } catch (err) {
        regFeedbackBox.textContent = err.message;
        regFeedbackBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    el('logoutBtn').addEventListener('click', async () => {
      await apiJSON('/api/auth/logout', { method: 'POST' }).catch(() => {});
      clearAuthToken();
      ['gridModal', 'lightboxModal', 'adminModal', 'uploadModal', 'editPhotoModal', 'confirmDialogModal'].forEach((id) => {
        el(id)?.classList.add('hidden');
      });
      state.user = null;
      el('galleryView').classList.add('hidden');
      el('authView').classList.remove('hidden');
      showToast('Đã đăng xuất an toàn.');
    });
  }

  // =========================================================================
  // 2. 3D CURVED CAROUSEL / COVERFLOW ENGINE (OPTIMIZED FOR MOBILE & DESKTOP)
  // =========================================================================
  function computeCardDimensions() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let cardW = 250;
    let cardH = 335;

    if (vw < 480) {
      // Proportional portrait frame sized gracefully above mobile bottom dock
      cardH = Math.min(285, Math.max(200, vh * 0.37));
      cardW = Math.round(cardH * 0.74);
    } else if (vw < 860) {
      cardH = Math.min(310, Math.max(210, vh * 0.40));
      cardW = Math.round(cardH * 0.75);
    } else {
      cardH = Math.min(365, Math.max(265, vh * 0.47));
      cardW = Math.round(cardH * 0.75);
    }

    const stage = el('carouselStage');
    stage.style.setProperty('--card-w', `${cardW}px`);
    stage.style.setProperty('--card-h', `${cardH}px`);
    return { cardW, cardH, vw };
  }

  function buildCarouselCards() {
    const viewport = el('carouselViewport');
    viewport.innerHTML = '';
    state.cardEls = [];

    const emptyBox = el('emptyGalleryState');
    const centerFrame = el('centerFocusFrame');

    if (!state.photos.length) {
      emptyBox.classList.remove('hidden');
      centerFrame.classList.add('hidden');
      return;
    }

    emptyBox.classList.add('hidden');
    centerFrame.classList.remove('hidden');
    computeCardDimensions();

    state.photos.forEach((photo, idx) => {
      const card = document.createElement('div');
      card.className = 'carousel-card';
      card.dataset.index = idx;

      const img = document.createElement('img');
      img.src = photo.image_url;
      img.alt = photo.title || 'Photo';
      img.loading = 'eager';
      img.decoding = 'async';

      card.appendChild(img);

      card.addEventListener('click', () => {
        if (state.dragMoved) return;
        const dist = Math.abs(shortestWrappedDelta(idx, state.scrollPos, state.photos.length));
        if (dist < 0.35) {
          openLightbox(idx);
        } else {
          snapToPhotoIndex(idx);
        }
      });

      viewport.appendChild(card);
      state.cardEls.push(card);
    });

    updateEditorialMeta(state.activeIndex, true);
  }

  function shortestWrappedDelta(cardIdx, scrollPos, total) {
    if (total <= 0) return 0;
    let diff = cardIdx - (((scrollPos % total) + total) % total);
    if (diff > total / 2) diff -= total;
    if (diff < -total / 2) diff += total;
    return diff;
  }

  function normalizeIndex(pos, total) {
    if (total <= 0) return 0;
    return ((Math.round(pos) % total) + total) % total;
  }

  function snapToPhotoIndex(targetIdx) {
    const total = state.photos.length;
    if (!total) return;
    const delta = shortestWrappedDelta(targetIdx, state.targetPos, total);
    state.targetPos = state.targetPos + delta;
  }

  function renderCarouselFrame() {
    const total = state.photos.length;
    if (total > 0 && state.cardEls.length === total) {
      if (!state.isDragging) {
        const diff = state.targetPos - state.scrollPos;
        state.scrollPos += diff * 0.12;
        if (Math.abs(diff) < 0.0005) state.scrollPos = state.targetPos;
      }

      const vw = window.innerWidth;
      const isMobile = vw < 640;
      const baseSpacing = isMobile ? Math.min(148, vw * 0.35) : Math.min(215, vw * 0.155);
      const visibleRange = Math.min(total / 2 + 0.5, isMobile ? 3.4 : 5.6);

      const nearestIdx = normalizeIndex(state.scrollPos, total);
      if (nearestIdx !== state.activeIndex) {
        state.activeIndex = nearestIdx;
        updateEditorialMeta(nearestIdx, false);
      }

      for (let i = 0; i < total; i++) {
        const card = state.cardEls[i];
        const d = shortestWrappedDelta(i, state.scrollPos, total);
        const absD = Math.abs(d);

        if (absD > visibleRange) {
          card.style.opacity = '0';
          card.style.pointerEvents = 'none';
          card.style.transform = 'translate3d(0, 0, -900px) scale(0.5)';
          continue;
        }

        const sign = d < 0 ? -1 : 1;
        const spreadX = sign * Math.pow(absD, 0.91) * baseSpacing;
        const depthZ = absD < 0.8
          ? -absD * 95
          : -76 + Math.pow(absD - 0.8, 1.32) * (isMobile ? 26 : 46);
        const rotY = Math.max(-56, Math.min(56, -d * (isMobile ? 19 : 14.5)));
        const scale = absD < 0.5
          ? 1 - absD * 0.08
          : 0.96 - Math.min(0.18, (absD - 0.5) * 0.035);
        const liftY = Math.pow(absD, 1.4) * -2.0;

        const opacity = absD > visibleRange - 0.8
          ? Math.max(0, (visibleRange - absD) / 0.8)
          : 1;

        card.style.opacity = opacity.toFixed(3);
        card.style.pointerEvents = opacity > 0.15 ? 'auto' : 'none';
        card.style.zIndex = String(100 - Math.round(absD * 15));
        card.style.transform = `translate3d(${spreadX.toFixed(1)}px, ${liftY.toFixed(1)}px, ${depthZ.toFixed(1)}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      }
    }

    requestAnimationFrame(renderCarouselFrame);
  }

  function updateEditorialMeta(idx, immediate) {
    const photo = state.photos[idx];
    if (!photo) return;

    const headline = document.querySelector('.editorial-headline');
    const applyContent = () => {
      el('activeCategory').textContent = '• ' + (photo.category || 'KHO ẢNH CHUNG · NỘI BỘ');
      el('activeTitle').textContent = photo.title || 'Khoảnh khắc nội bộ.';
      el('activeSubtitle').textContent = photo.subtitle || '';
      el('activeDescription').textContent = photo.description || '';
      el('footerTitleMini').textContent = (photo.title || '').replace(/\.$/, '');
      el('footerUploaderMini').textContent = photo.uploader_name ? `Đăng bởi ${photo.uploader_name}` : 'Kho chung';

      const total = state.photos.length;
      el('carouselCounter').textContent = `${String(idx + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
      const pct = total > 0 ? ((idx + 1) / total) * 100 : 100;
      el('carouselProgressBar').style.width = `${Math.max(12, pct)}%`;
    };

    if (immediate || !headline) {
      applyContent();
      return;
    }

    headline.style.opacity = '0.32';
    headline.style.transform = 'translateY(3px)';
    setTimeout(() => {
      applyContent();
      headline.style.opacity = '1';
      headline.style.transform = 'translateY(0)';
    }, 90);
  }

  function initCarouselInteractions() {
    const stage = el('carouselStage');

    stage.addEventListener('pointerdown', (e) => {
      if (!state.photos.length) return;
      state.isDragging = true;
      state.dragMoved = false;
      state.dragStartX = e.clientX;
      state.dragStartY = e.clientY;
      state.dragStartPos = state.scrollPos;
      state.lastPointerX = e.clientX;
      state.lastPointerTime = performance.now();
      state.velocity = 0;
    });

    window.addEventListener('pointermove', (e) => {
      if (!state.isDragging) return;
      const dx = e.clientX - state.dragStartX;
      const dy = e.clientY - state.dragStartY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
        state.dragMoved = true;
      }
      const sensitivity = window.innerWidth < 640 ? 125 : 210;
      state.scrollPos = state.dragStartPos - dx / sensitivity;
      state.targetPos = state.scrollPos;

      const now = performance.now();
      const dt = Math.max(8, now - state.lastPointerTime);
      state.velocity = (e.clientX - state.lastPointerX) / dt;
      state.lastPointerX = e.clientX;
      state.lastPointerTime = now;
    });

    const endDrag = () => {
      if (!state.isDragging) return;
      state.isDragging = false;
      const momentumCards = -state.velocity * 2.2;
      state.targetPos = Math.round(state.scrollPos + momentumCards);
      setTimeout(() => {
        state.dragMoved = false;
      }, 65);
    };

    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    stage.addEventListener(
      'wheel',
      (e) => {
        if (!state.photos.length) return;
        e.preventDefault();
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        state.targetPos += delta * 0.0045;
        clearTimeout(stage._wheelSnapTimer);
        stage._wheelSnapTimer = setTimeout(() => {
          state.targetPos = Math.round(state.targetPos);
        }, 160);
      },
      { passive: false }
    );

    el('prevPhotoBtn')?.addEventListener('click', () => {
      state.targetPos = Math.round(state.targetPos) - 1;
    });
    el('nextPhotoBtn')?.addEventListener('click', () => {
      state.targetPos = Math.round(state.targetPos) + 1;
    });

    window.addEventListener('resize', () => {
      if (state.photos.length) computeCardDimensions();
    });

    window.addEventListener('keydown', (e) => {
      if (!state.user) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

      if (activeConfirmResolver) {
        if (e.key === 'Escape') activeConfirmResolver(false);
        if (e.key === 'Enter') activeConfirmResolver(true);
        return;
      }

      if (state.lightboxOpen) {
        if (e.key === 'Escape') closeLightbox();
        if (e.key === 'ArrowLeft') stepLightbox(-1);
        if (e.key === 'ArrowRight') stepLightbox(1);
        if (e.key === '+' || e.key === '=') zoomByStep(0.4);
        if (e.key === '-') zoomByStep(-0.4);
        if (e.key === '0') resetLightboxZoom(true);
        return;
      }

      if (!document.querySelector('.dialog-overlay:not(.hidden)')) {
        if (e.key === 'ArrowLeft') state.targetPos = Math.round(state.targetPos) - 1;
        if (e.key === 'ArrowRight') state.targetPos = Math.round(state.targetPos) + 1;
        if (e.key === 'Enter' && state.photos.length) openLightbox(state.activeIndex);
      }
    });
  }

  // =========================================================================
  // 3. LIGHTBOX + PINCH/WHEEL/DOUBLE-TAP ZOOM + PAN + NATIVE SHARE
  // =========================================================================
  const lbZoom = {
    scale: 1,
    tx: 0,
    ty: 0,
    minScale: 1,
    maxScale: 5,
    isPanning: false,
    panStartX: 0,
    panStartY: 0,
    panOriginX: 0,
    panOriginY: 0,
    pinchStartDist: 0,
    pinchStartScale: 1,
    pinchMidX: 0,
    pinchMidY: 0,
    pinchOriginTx: 0,
    pinchOriginTy: 0,
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
  };

  function clampLightboxPan(scale, tx, ty) {
    if (scale <= 1.01) return { tx: 0, ty: 0 };
    const frame = el('lightboxFrame');
    if (!frame) return { tx, ty };
    const baseW = frame.offsetWidth || 320;
    const baseH = frame.offsetHeight || 420;
    const maxX = Math.max(40, ((scale - 1) * baseW) / 2);
    const maxY = Math.max(40, ((scale - 1) * baseH) / 2);
    return {
      tx: Math.max(-maxX, Math.min(maxX, tx)),
      ty: Math.max(-maxY, Math.min(maxY, ty)),
    };
  }

  function applyLightboxTransform(animated = false) {
    const frame = el('lightboxFrame');
    const readout = el('lbZoomResetBtn');
    if (!frame) return;

    const clamped = clampLightboxPan(lbZoom.scale, lbZoom.tx, lbZoom.ty);
    lbZoom.tx = clamped.tx;
    lbZoom.ty = clamped.ty;

    frame.style.transition = animated ? 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)' : 'none';
    frame.style.transform = `translate3d(${lbZoom.tx.toFixed(1)}px, ${lbZoom.ty.toFixed(1)}px, 0) scale(${lbZoom.scale.toFixed(3)})`;
    frame.classList.toggle('is-zoomed', lbZoom.scale > 1.02);

    if (readout) {
      readout.textContent = `${Math.round(lbZoom.scale * 100)}%`;
    }
  }

  function resetLightboxZoom(animated = false) {
    lbZoom.scale = 1;
    lbZoom.tx = 0;
    lbZoom.ty = 0;
    lbZoom.isPanning = false;
    applyLightboxTransform(animated);
  }

  function setLightboxZoomAtPoint(newScale, clientX, clientY, animated = false) {
    const frame = el('lightboxFrame');
    if (!frame) return;
    const clampedScale = Math.max(lbZoom.minScale, Math.min(lbZoom.maxScale, newScale));
    if (clampedScale <= 1.01) {
      resetLightboxZoom(animated);
      return;
    }

    const rect = frame.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const ratio = clampedScale / lbZoom.scale;

    // Preserve focal point under cursor / finger while zooming
    lbZoom.tx = lbZoom.tx - (clientX - cx) * (ratio - 1);
    lbZoom.ty = lbZoom.ty - (clientY - cy) * (ratio - 1);
    lbZoom.scale = clampedScale;
    applyLightboxTransform(animated);
  }

  function zoomByStep(delta) {
    const swipeArea = el('lightboxSwipeArea');
    const rect = swipeArea.getBoundingClientRect();
    setLightboxZoomAtPoint(
      lbZoom.scale + delta,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      true
    );
  }

  function initLightbox() {
    el('lbCloseBtn').addEventListener('click', closeLightbox);
    el('lightboxBackdrop').addEventListener('click', closeLightbox);
    el('lbPrevBtn').addEventListener('click', () => stepLightbox(-1));
    el('lbNextBtn').addEventListener('click', () => stepLightbox(1));

    el('lbZoomInBtn')?.addEventListener('click', () => zoomByStep(0.5));
    el('lbZoomOutBtn')?.addEventListener('click', () => zoomByStep(-0.5));
    el('lbZoomResetBtn')?.addEventListener('click', () => resetLightboxZoom(true));

    const swipeArea = el('lightboxSwipeArea');
    const frame = el('lightboxFrame');

    // 1. Desktop Mouse Wheel & Trackpad Pinch-Zoom inside Lightbox
    swipeArea.addEventListener(
      'wheel',
      (e) => {
        if (!state.lightboxOpen) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        setLightboxZoomAtPoint(lbZoom.scale * factor, e.clientX, e.clientY, false);
      },
      { passive: false }
    );

    // 2. Desktop Double-Click to Toggle 1x <-> 2.5x Zoom at Cursor
    frame.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (lbZoom.scale > 1.08) {
        resetLightboxZoom(true);
      } else {
        setLightboxZoomAtPoint(2.5, e.clientX, e.clientY, true);
      }
    });

    // 3. Desktop Mouse Drag-to-Pan when Zoomed In
    frame.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || lbZoom.scale <= 1.02) return;
      e.preventDefault();
      lbZoom.isPanning = true;
      lbZoom.panStartX = e.clientX;
      lbZoom.panStartY = e.clientY;
      lbZoom.panOriginX = lbZoom.tx;
      lbZoom.panOriginY = lbZoom.ty;
    });

    window.addEventListener('mousemove', (e) => {
      if (!lbZoom.isPanning || !state.lightboxOpen) return;
      lbZoom.tx = lbZoom.panOriginX + (e.clientX - lbZoom.panStartX);
      lbZoom.ty = lbZoom.panOriginY + (e.clientY - lbZoom.panStartY);
      applyLightboxTransform(false);
    });

    window.addEventListener('mouseup', () => {
      lbZoom.isPanning = false;
    });

    // 4. Mobile Touch: 2-Finger Pinch-to-Zoom + Double-Tap Zoom + 1-Finger Pan (when zoomed) or Swipe Slide (when 1x)
    let lbTouchX = 0;
    let lbTouchY = 0;
    let wasPinching = false;

    function touchDist(t1, t2) {
      return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
    }

    swipeArea.addEventListener(
      'touchstart',
      (e) => {
        if (e.target.closest('button')) return;

        if (e.touches.length === 2) {
          e.preventDefault();
          wasPinching = true;
          lbZoom.isPanning = false;
          lbZoom.pinchStartDist = Math.max(10, touchDist(e.touches[0], e.touches[1]));
          lbZoom.pinchStartScale = lbZoom.scale;
          lbZoom.pinchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          lbZoom.pinchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          lbZoom.pinchOriginTx = lbZoom.tx;
          lbZoom.pinchOriginTy = lbZoom.ty;
          return;
        }

        if (e.touches.length === 1) {
          const t = e.touches[0];
          const now = performance.now();
          const dt = now - lbZoom.lastTapTime;
          const distTap = Math.hypot(t.clientX - lbZoom.lastTapX, t.clientY - lbZoom.lastTapY);

          // Double-tap on mobile toggles 1x <-> 2.6x smoothly at finger position!
          if (dt > 40 && dt < 310 && distTap < 36) {
            e.preventDefault();
            lbZoom.lastTapTime = 0;
            if (lbZoom.scale > 1.08) {
              resetLightboxZoom(true);
            } else {
              setLightboxZoomAtPoint(2.6, t.clientX, t.clientY, true);
            }
            return;
          }

          lbZoom.lastTapTime = now;
          lbZoom.lastTapX = t.clientX;
          lbZoom.lastTapY = t.clientY;
          lbTouchX = t.clientX;
          lbTouchY = t.clientY;

          if (lbZoom.scale > 1.02) {
            lbZoom.isPanning = true;
            lbZoom.panStartX = t.clientX;
            lbZoom.panStartY = t.clientY;
            lbZoom.panOriginX = lbZoom.tx;
            lbZoom.panOriginY = lbZoom.ty;
          }
        }
      },
      { passive: false }
    );

    swipeArea.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length === 2) {
          e.preventDefault();
          const curDist = Math.max(10, touchDist(e.touches[0], e.touches[1]));
          const newScale = Math.max(
            lbZoom.minScale,
            Math.min(lbZoom.maxScale, lbZoom.pinchStartScale * (curDist / lbZoom.pinchStartDist))
          );
          const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;

          lbZoom.scale = newScale;
          lbZoom.tx = lbZoom.pinchOriginTx + (midX - lbZoom.pinchMidX);
          lbZoom.ty = lbZoom.pinchOriginTy + (midY - lbZoom.pinchMidY);
          applyLightboxTransform(false);
          return;
        }

        if (e.touches.length === 1 && lbZoom.isPanning && lbZoom.scale > 1.02) {
          e.preventDefault();
          const t = e.touches[0];
          lbZoom.tx = lbZoom.panOriginX + (t.clientX - lbZoom.panStartX);
          lbZoom.ty = lbZoom.panOriginY + (t.clientY - lbZoom.panStartY);
          applyLightboxTransform(false);
        }
      },
      { passive: false }
    );

    swipeArea.addEventListener(
      'touchend',
      (e) => {
        if (e.touches.length === 0) {
          lbZoom.isPanning = false;
          if (lbZoom.scale <= 1.03) {
            lbZoom.scale = 1;
            lbZoom.tx = 0;
            lbZoom.ty = 0;
            applyLightboxTransform(true);
          }

          if (!wasPinching && lbZoom.scale <= 1.03 && e.changedTouches.length) {
            const dx = e.changedTouches[0].clientX - lbTouchX;
            const dy = e.changedTouches[0].clientY - lbTouchY;
            if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
              stepLightbox(dx < 0 ? 1 : -1);
            }
          }
          wasPinching = false;
        }
      },
      { passive: true }
    );

    // Mobile Web Share API support
    const shareBtn = el('lbShareBtn');
    if (navigator.share) {
      shareBtn.classList.remove('hidden');
      shareBtn.addEventListener('click', async () => {
        const p = state.photos[state.lightboxIndex];
        if (!p) return;
        try {
          await navigator.share({
            title: p.title || 'Kho Ảnh Nội Bộ',
            text: p.description || p.subtitle || '',
            url: new URL(p.image_url, window.location.origin).href,
          });
        } catch (_) {}
      });
    }

    el('lbDeleteBtn').addEventListener('click', async () => {
      const targetIndex = state.lightboxIndex;
      const photo = state.photos[targetIndex];
      if (!photo) return;

      const ok = await openThemeDialog({
        title: 'Xóa ảnh khỏi kho chung',
        message: 'Bức ảnh này sẽ được xóa vĩnh viễn khỏi Kho ảnh nội bộ và thư mục Google Drive của nhóm. Bạn chắc chắn muốn xóa chứ?',
        confirmText: 'Xóa ảnh này',
        cancelText: 'Giữ lại',
        danger: true,
        photo,
      });
      if (!ok) return;

      try {
        await apiJSON(`/api/photos/${encodeURIComponent(photo.id)}`, { method: 'DELETE' });
        showToast('Đã xóa ảnh khỏi kho.');
        await reloadPhotos();

        // Stay right inside Lightbox (and refresh Album Grid if it was open behind Lightbox!)
        if (!el('gridModal').classList.contains('hidden')) {
          renderAlbumGrid();
        }

        if (state.photos.length > 0) {
          state.lightboxIndex = Math.min(targetIndex, state.photos.length - 1);
          state.activeIndex = state.lightboxIndex;
          state.scrollPos = state.lightboxIndex;
          state.targetPos = state.lightboxIndex;
          buildFilmstrip();
          renderLightboxSlide(state.lightboxIndex);
        } else {
          closeLightbox();
        }
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Filmstrip horizontal drag-to-scroll & mouse wheel horizontal gliding
    const stripEl = el('lightboxFilmstrip');
    let stripDown = false;
    let stripMoved = false;
    let stripStartX = 0;
    let stripStartLeft = 0;

    stripEl.addEventListener(
      'wheel',
      (e) => {
        if (stripEl.scrollWidth <= stripEl.clientWidth) return;
        e.preventDefault();
        e.stopPropagation();
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        stripEl.scrollLeft += delta;
      },
      { passive: false }
    );

    stripEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      stripDown = true;
      stripMoved = false;
      stripStartX = e.clientX;
      stripStartLeft = stripEl.scrollLeft;
      stripEl.classList.add('is-dragging');
    });

    window.addEventListener('mousemove', (e) => {
      if (!stripDown) return;
      const dx = e.clientX - stripStartX;
      if (Math.abs(dx) > 5) {
        stripMoved = true;
      }
      stripEl.scrollLeft = stripStartLeft - dx;
    });

    window.addEventListener('mouseup', () => {
      if (!stripDown) return;
      stripDown = false;
      stripEl.classList.remove('is-dragging');
      setTimeout(() => {
        stripMoved = false;
      }, 45);
    });
    stripEl._wasDragged = () => stripMoved;

    el('lbEditBtn').addEventListener('click', () => {
      const photo = state.photos[state.lightboxIndex];
      if (!photo) return;
      el('editPhotoId').value = photo.id;
      el('editTitle').value = photo.title || '';
      el('editSubtitle').value = photo.subtitle || '';
      el('editCategory').value = photo.category || '';
      el('editDescription').value = photo.description || '';
      el('editPhotoModal').classList.remove('hidden');
    });

    el('editPhotoForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = el('editPhotoId').value;
      try {
        await apiJSON(`/api/photos/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: el('editTitle').value.trim(),
            subtitle: el('editSubtitle').value.trim(),
            category: el('editCategory').value.trim(),
            description: el('editDescription').value.trim(),
          }),
        });
        el('editPhotoModal').classList.add('hidden');
        showToast('Đã cập nhật thông tin ảnh.');
        await reloadPhotos();
        if (state.lightboxOpen) renderLightboxSlide(state.lightboxIndex);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  function openLightbox(idx) {
    if (!state.photos.length) return;
    state.lightboxOpen = true;
    state.lightboxIndex = idx;
    el('lightboxModal').classList.remove('hidden');
    buildFilmstrip();
    renderLightboxSlide(idx);
  }

  function closeLightbox() {
    state.lightboxOpen = false;
    el('lightboxModal').classList.add('hidden');
  }

  function stepLightbox(dir) {
    const total = state.photos.length;
    if (!total) return;
    state.lightboxIndex = (state.lightboxIndex + dir + total) % total;
    renderLightboxSlide(state.lightboxIndex);
    snapToPhotoIndex(state.lightboxIndex);
  }

  function buildFilmstrip() {
    const strip = el('lightboxFilmstrip');
    strip.innerHTML = '';
    state.photos.forEach((p, idx) => {
      const thumb = document.createElement('div');
      thumb.className = 'film-thumb' + (idx === state.lightboxIndex ? ' active' : '');
      const img = document.createElement('img');
      img.src = p.image_url;
      img.alt = p.title || '';
      img.loading = 'lazy';
      thumb.appendChild(img);
      thumb.addEventListener('click', () => {
        if (strip._wasDragged && strip._wasDragged()) return;
        state.lightboxIndex = idx;
        renderLightboxSlide(idx);
        snapToPhotoIndex(idx);
      });
      strip.appendChild(thumb);
    });
  }

  function renderLightboxSlide(idx) {
    const p = state.photos[idx];
    if (!p) return;

    resetLightboxZoom(false);
    el('lightboxImage').src = p.image_url;
    el('lightboxImage').alt = p.title || '';
    el('lbCaptionText').textContent = `[${(p.title || '').replace(/\.$/, '')} / ${p.category || 'KHO ẢNH CHUNG'}]`;
    el('lbUploaderText').textContent = p.uploader_name ? `Đăng bởi ${p.uploader_name}` : 'Kho ảnh chung';

    const dlBtn = el('lbDownloadBtn');
    dlBtn.href = p.image_url;
    dlBtn.setAttribute('download', p.file_name || 'photo.jpg');

    el('lbEditBtn').classList.toggle('hidden', !p.can_edit);
    el('lbDeleteBtn').classList.toggle('hidden', !p.can_edit);

    const thumbs = el('lightboxFilmstrip').querySelectorAll('.film-thumb');
    thumbs.forEach((t, i) => {
      const active = i === idx;
      t.classList.toggle('active', active);
      if (active) {
        t.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      }
    });
  }

  // =========================================================================
  // 4. DIRECT UPLOAD & MOBILE CAMERA CAPTURE
  // =========================================================================
  function initUploadModal() {
    const modal = el('uploadModal');
    const fileInput = el('photoFileInput');
    const cameraInput = el('cameraCaptureInput');
    const dropZone = el('dropZone');
    const previewStrip = el('uploadPreviewStrip');

    const openModal = () => modal.classList.remove('hidden');
    el('openUploadBtn')?.addEventListener('click', openModal);
    el('mobNavUploadFab')?.addEventListener('click', openModal);
    el('emptyUploadCta')?.addEventListener('click', openModal);

    el('pickGalleryBtn')?.addEventListener('click', () => fileInput.click());
    el('takeCameraBtn')?.addEventListener('click', () => cameraInput.click());

    function setChosenFiles(fileList) {
      state.selectedFiles = Array.from(fileList || []);
      previewStrip.innerHTML = '';
      if (!state.selectedFiles.length) {
        previewStrip.classList.add('hidden');
        return;
      }
      previewStrip.classList.remove('hidden');
      state.selectedFiles.slice(0, 8).forEach((file) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
          const img = document.createElement('img');
          img.src = ev.target.result;
          previewStrip.appendChild(img);
        };
        reader.readAsDataURL(file);
      });
    }

    fileInput.addEventListener('change', () => setChosenFiles(fileInput.files));
    cameraInput.addEventListener('change', () => setChosenFiles(cameraInput.files));

    dropZone.addEventListener('click', () => fileInput.click());
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
      if (e.dataTransfer.files?.length) {
        setChosenFiles(e.dataTransfer.files);
      }
    });

    el('uploadForm').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.selectedFiles.length) {
        showToast('Vui lòng chạm chọn ảnh hoặc chụp từ Camera trước nhé!', true);
        return;
      }

      const formData = new FormData();
      state.selectedFiles.forEach((f) => formData.append('photos', f));
      formData.append('title', el('upTitle').value.trim());
      formData.append('subtitle', el('upSubtitle').value.trim());
      formData.append('category', el('upCategory').value.trim());
      formData.append('description', el('upDescription').value.trim());

      const progWrap = el('uploadProgressWrap');
      const progFill = el('uploadProgressFill');
      const progText = el('uploadProgressText');
      const submitBtn = el('uploadSubmitBtn');

      progWrap.classList.remove('hidden');
      progFill.style.width = '6%';
      progText.textContent = state.driveReady
        ? 'Đang tải ảnh lên & đồng bộ thẳng vào Google Drive...'
        : 'Đang tải ảnh lên kho chung...';
      submitBtn.disabled = true;

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/photos/upload', true);
      const savedTok = getSavedToken();
      if (savedTok) {
        xhr.setRequestHeader('Authorization', `Bearer ${savedTok}`);
      }

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.min(92, Math.round((ev.loaded / ev.total) * 92));
          progFill.style.width = pct + '%';
        }
      };

      xhr.onload = async () => {
        submitBtn.disabled = false;
        progWrap.classList.add('hidden');
        let resp = {};
        try {
          resp = JSON.parse(xhr.responseText);
        } catch (_) {}

        if (xhr.status >= 200 && xhr.status < 300) {
          progFill.style.width = '100%';
          el('uploadForm').reset();
          el('upCategory').value = 'KHO ẢNH CHUNG · NỘI BỘ';
          state.selectedFiles = [];
          previewStrip.innerHTML = '';
          previewStrip.classList.add('hidden');
          modal.classList.add('hidden');

          const count = resp.uploaded?.length || 1;
          if (resp.drive_synced) {
            showToast(`✅ Đã tải ${count} ảnh vào thư mục Google Drive của nhóm!`);
          } else if (resp.drive_warnings?.length) {
            showToast(`Đã lưu ${count} ảnh (Lưu ý Drive: ${resp.drive_warnings[0]})`, true);
          } else {
            showToast(`Đã tải lên ${count} ảnh vào kho chung!`);
          }

          await reloadPhotos();
          state.scrollPos = 0;
          state.targetPos = 0;
        } else {
          showToast(resp.error || 'Tải ảnh thất bại', true);
        }
      };

      xhr.onerror = () => {
        submitBtn.disabled = false;
        progWrap.classList.add('hidden');
        showToast('Lỗi mạng khi tải ảnh lên máy chủ', true);
      };

      xhr.send(formData);
    });
  }

  // =========================================================================
  // 5. ALBUM GRID & MOBILE BOTTOM DOCK NAVIGATION
  // =========================================================================
  function initGridAndMobileDock() {
    const openAlbum = () => {
      renderAlbumGrid();
      el('gridModal').classList.remove('hidden');
    };

    el('openGridDrawerBtn')?.addEventListener('click', openAlbum);
    el('mobNavAlbumBtn')?.addEventListener('click', openAlbum);
    el('mobNav3DBtn')?.addEventListener('click', () => {
      document.querySelectorAll('.dialog-overlay').forEach((d) => d.classList.add('hidden'));
      closeLightbox();
    });

    el('gridSearchInput')?.addEventListener('input', renderAlbumGrid);
  }

  function renderAlbumGrid() {
    const query = (el('gridSearchInput').value || '').toLowerCase().trim();
    const cats = ['ALL', ...new Set(state.photos.map((p) => p.category || 'KHO ẢNH CHUNG'))];

    const chipsBox = el('categoryChips');
    chipsBox.innerHTML = '';
    cats.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cat-chip' + (state.gridFilterCat === c ? ' active' : '');
      btn.textContent = c === 'ALL' ? `Tất cả (${state.photos.length})` : c;
      btn.addEventListener('click', () => {
        state.gridFilterCat = c;
        renderAlbumGrid();
      });
      chipsBox.appendChild(btn);
    });

    const grid = el('photoGridContainer');
    grid.innerHTML = '';

    state.photos.forEach((p, idx) => {
      if (state.gridFilterCat !== 'ALL' && p.category !== state.gridFilterCat) return;
      const hay = `${p.title} ${p.subtitle} ${p.category} ${p.uploader_name}`.toLowerCase();
      if (query && !hay.includes(query)) return;

      const card = document.createElement('div');
      card.className = 'grid-photo-item';
      card.innerHTML = `
        <img src="${p.image_url}" alt="" loading="lazy" />
        <div class="grid-photo-overlay">${escapeHTML(p.title || '')}</div>
      `;

      if (p.can_edit) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'grid-delete-btn';
        delBtn.title = 'Xóa ảnh này';
        delBtn.textContent = '✕';
        delBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          const ok = await openThemeDialog({
            title: 'Xóa ảnh khỏi Album',
            message: 'Bức ảnh này sẽ được xóa khỏi Kho ảnh chung và Google Drive. Bạn vẫn sẽ ở lại màn hình Album xem hết sau khi xóa.',
            confirmText: 'Xóa ảnh',
            cancelText: 'Hủy',
            danger: true,
            photo: p,
          });
          if (!ok) return;
          try {
            await apiJSON(`/api/photos/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
            showToast('Đã xóa ảnh khỏi Album.');
            await reloadPhotos();
            renderAlbumGrid();
          } catch (err) {
            showToast(err.message, true);
          }
        });
        card.appendChild(delBtn);
      }

      // Clicking a photo inside "Xem hết Album" opens Lightbox ON TOP while keeping Album Grid open underneath!
      card.addEventListener('click', () => {
        snapToPhotoIndex(idx);
        openLightbox(idx);
      });
      grid.appendChild(card);
    });
  }

  // =========================================================================
  // 6. ADMIN PANEL & GOOGLE DRIVE STORAGE INTEGRATION
  // =========================================================================
  function initAdminPanel() {
    const openAdmin = async (defaultTab) => {
      el('adminModal').classList.remove('hidden');
      if (defaultTab) {
        document.querySelector(`[data-tab="${defaultTab}"]`)?.click();
      }
      await Promise.all([loadAdminUsers(), loadAdminDriveStatus()]);
    };

    el('openAdminBtn')?.addEventListener('click', () => openAdmin());
    el('mobNavAdminBtn')?.addEventListener('click', () => openAdmin());
    el('quickConnectDriveBtn')?.addEventListener('click', () => openAdmin('tabDrive'));

    document.querySelectorAll('.admin-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        document.querySelectorAll('.admin-tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.admin-tab-pane').forEach((p) => p.classList.add('hidden'));
        tabBtn.classList.add('active');
        el(tabBtn.dataset.tab).classList.remove('hidden');
      });
    });

    el('adminCreateUserForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiJSON('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({
            display_name: el('newMemName').value.trim(),
            email: el('newMemEmail').value.trim(),
            password: el('newMemPass').value,
            role: el('newMemRole').value,
          }),
        });
        el('adminCreateUserForm').reset();
        showToast('Đã cấp tài khoản thành viên mới (đã duyệt sẵn)!');
        await loadAdminUsers();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    el('copyRedirectUriBtn').addEventListener('click', () => {
      const uri = el('oauthRedirectUriText').textContent;
      navigator.clipboard.writeText(uri).then(() => showToast('Đã sao chép Redirect URI!'));
    });

    el('copyRefreshTokenBtn')?.addEventListener('click', () => {
      if (!state.latestRefreshToken) return;
      navigator.clipboard
        .writeText(state.latestRefreshToken)
        .then(() => showToast('Đã sao chép GOOGLE_REFRESH_TOKEN!'));
    });

    el('connectGoogleOAuthBtn').addEventListener('click', async () => {
      try {
        const res = await apiJSON('/api/admin/drive/oauth-url', {
          method: 'POST',
          body: JSON.stringify({
            client_id: el('gdClientId').value.trim(),
            client_secret: el('gdClientSecret').value.trim(),
            folder_name: el('gdFolderName').value.trim(),
            folder_id: el('gdFolderId').value.trim(),
          }),
        });
        window.location.href = res.auth_url;
      } catch (err) {
        showToast(err.message, true);
      }
    });

    el('saveDriveManualBtn').addEventListener('click', async () => {
      try {
        const res = await apiJSON('/api/admin/drive/config', {
          method: 'POST',
          body: JSON.stringify({
            client_id: el('gdClientId').value.trim(),
            client_secret: el('gdClientSecret').value.trim(),
            folder_id: el('gdFolderId').value.trim(),
            folder_name: el('gdFolderName').value.trim(),
          }),
        });
        showToast(res.connected ? 'Đã lưu & đồng bộ Google Drive!' : 'Đã lưu thông số cấu hình.');
        await loadAdminDriveStatus();
        updateDriveBadge(res.connected);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    el('forceSyncDriveBtn').addEventListener('click', async () => {
      try {
        const res = await apiJSON('/api/admin/drive/sync', { method: 'POST' });
        if (res.refresh_token) {
          state.latestRefreshToken = res.refresh_token;
          el('refreshTokenExportBox')?.classList.remove('hidden');
        }
        showToast('Đã đồng bộ tài khoản & quét ảnh mới từ thư mục Google Drive!');
        await Promise.all([loadAdminDriveStatus(), reloadPhotos()]);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  async function loadAdminUsers() {
    if (!state.user || state.user.role !== 'admin') return;
    try {
      const res = await apiJSON('/api/admin/users');
      const users = res.users || [];
      const pendingCount = users.filter((u) => u.status === 'pending').length;

      [el('pendingUsersBadge'), el('tabPendingCount'), el('mobPendingBadge')].forEach((b) => {
        if (!b) return;
        b.textContent = String(pendingCount);
        b.classList.toggle('hidden', pendingCount === 0);
      });

      const list = el('usersTableWrap');
      list.innerHTML = '';

      users.forEach((u) => {
        const row = document.createElement('div');
        row.className = 'user-row' + (u.status === 'pending' ? ' is-pending' : '');

        const statusLabel =
          u.status === 'approved' ? 'Đã duyệt' : u.status === 'pending' ? 'Chờ duyệt' : 'Đã khóa';
        const roleLabel = u.role === 'admin' ? ' · Admin' : '';

        row.innerHTML = `
          <div class="u-info-main">
            <div class="u-name-line">
              <span>${escapeHTML(u.display_name)}</span>
              <span class="status-pill ${u.status}">${statusLabel}${roleLabel}</span>
            </div>
            <div class="u-email-line">${escapeHTML(u.email)}</div>
          </div>
          <div class="u-actions"></div>
        `;

        const actions = row.querySelector('.u-actions');

        if (u.status !== 'approved') {
          const approveBtn = makeActionBtn('✓ Duyệt ngay', 'btn-teal-solid', async () => {
            await patchUser(u.id, { status: 'approved' });
            showToast(`Đã duyệt tài khoản ${u.email}!`);
          });
          approveBtn.style.padding = '6px 12px';
          approveBtn.style.fontSize = '0.78rem';
          actions.appendChild(approveBtn);
        } else if (u.id !== state.user.id) {
          actions.appendChild(
            makeActionBtn('Tạm khóa', 'btn-ghost-sm', async () => {
              await patchUser(u.id, { status: 'disabled' });
              showToast(`Đã tạm khóa ${u.email}`);
            })
          );
        }

        actions.appendChild(
          makeActionBtn('Đặt lại MK', 'btn-ghost-sm', async () => {
            const np = await openThemeDialog({
              title: 'Đặt lại mật khẩu thành viên',
              message: `Nhập mật khẩu mới cho tài khoản ${u.email}:`,
              confirmText: 'Lưu mật khẩu',
              cancelText: 'Hủy',
              danger: false,
              promptPlaceholder: 'Nhập mật khẩu mới (tối thiểu 6 ký tự)...',
            });
            if (!np) return;
            await patchUser(u.id, { password: np });
            showToast(`Đã cập nhật mật khẩu cho ${u.email}`);
          })
        );

        if (u.id !== state.user.id) {
          actions.appendChild(
            makeActionBtn('Xóa', 'btn-ghost-sm', async () => {
              const ok = await openThemeDialog({
                title: 'Xóa tài khoản thành viên',
                message: `Bạn có chắc muốn xóa vĩnh viễn tài khoản ${u.email} khỏi hệ thống nội bộ?`,
                confirmText: 'Xóa tài khoản',
                cancelText: 'Giữ lại',
                danger: true,
              });
              if (!ok) return;
              await apiJSON(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'DELETE' });
              showToast('Đã xóa tài khoản.');
              await loadAdminUsers();
            })
          );
        }

        list.appendChild(row);
      });
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function makeActionBtn(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', async () => {
      try {
        await onClick();
        await loadAdminUsers();
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return b;
  }

  async function patchUser(uid, body) {
    await apiJSON(`/api/admin/users/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  async function loadAdminDriveStatus() {
    if (!state.user || state.user.role !== 'admin') return;
    try {
      const d = await apiJSON('/api/admin/drive');
      el('oauthRedirectUriText').textContent = d.redirect_uri;
      if (d.client_id) el('gdClientId').value = d.client_id;
      if (d.folder_name) el('gdFolderName').value = d.folder_name;
      if (d.folder_id) el('gdFolderId').value = d.folder_id;

      const title = el('driveStatusTitle');
      const desc = el('driveStatusDesc');
      const folderLink = el('driveFolderLink');
      const syncBtn = el('forceSyncDriveBtn');

      updateDriveBadge(d.connected);

      if (d.connected) {
        title.textContent = '✅ Đang lưu trữ vĩnh viễn trên Google Drive';
        const acc = d.connected_email ? ` (${d.connected_email})` : '';
        const folderInfo = d.folder_name || 'Kho_Anh_Noi_Bo_Vault';
        desc.textContent = `Mọi bức ảnh tải lên từ điện thoại/máy tính và danh sách thành viên đều được lưu thẳng vào thư mục "${folderInfo}" trên Google Drive${acc}.`;
        if (d.folder_url) {
          folderLink.href = d.folder_url;
          folderLink.classList.remove('hidden');
        }
        syncBtn.classList.remove('hidden');
      } else {
        title.textContent = '⚠️ Đang lưu tạm trên máy chủ (Chưa nối Google Drive)';
        desc.textContent =
          'Hiện tại ảnh tải lên mới lưu trong bộ nhớ tạm của server (/tmp). Hãy bấm kết nối Google Drive bên dưới để mọi bức ảnh gốc được cất giữ vĩnh viễn trên Google Drive của anh!';
        folderLink.classList.add('hidden');
        syncBtn.classList.add('hidden');
      }

      if (d.last_sync_error) {
        desc.textContent += ` [Lưu ý đồng bộ: ${d.last_sync_error}]`;
      }
    } catch (_) {}
  }

  function updateDriveBadge(connected) {
    state.driveReady = !!connected;
    const badge = el('driveSyncBadge');
    if (badge) {
      if (connected) {
        badge.textContent = 'Google Drive';
        badge.classList.add('drive-ok');
      } else {
        badge.textContent = 'Lưu tạm';
        badge.classList.remove('drive-ok');
      }
    }
    const reminder = el('adminDriveReminder');
    if (reminder) {
      const showReminder = state.user?.role === 'admin' && !connected;
      reminder.classList.toggle('hidden', !showReminder);
    }
  }

  // =========================================================================
  // CLOSE DIALOG BINDINGS & BOOTSTRAP
  // =========================================================================
  function initCloseButtons() {
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        el(btn.dataset.close)?.classList.add('hidden');
      });
    });

    document.querySelectorAll('.dialog-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.add('hidden');
      });
    });
  }

  async function reloadPhotos() {
    const res = await apiJSON('/api/photos');
    state.photos = res.photos || [];
    updateDriveBadge(res.drive_ready);
    if (state.activeIndex >= state.photos.length) {
      state.activeIndex = 0;
      state.scrollPos = 0;
      state.targetPos = 0;
    }
    buildCarouselCards();
  }

  async function enterGallery() {
    el('authView').classList.add('hidden');
    el('galleryView').classList.remove('hidden');

    const u = state.user;
    el('currentUserName').textContent = u.display_name || u.email;
    el('currentUserAvatar').textContent = (u.display_name || u.email || 'U').trim().charAt(0).toUpperCase();

    const isAdmin = u.role === 'admin';
    el('openAdminBtn')?.classList.toggle('hidden', !isAdmin);
    el('mobNavAdminBtn')?.classList.toggle('hidden', !isAdmin);

    await reloadPhotos();
    if (isAdmin) {
      loadAdminUsers();
    }

    // Handle PWA shortcut actions & OAuth callback notifications
    const params = new URLSearchParams(window.location.search);
    const oauthState = params.get('drive_oauth');
    const action = params.get('action');

    if (oauthState || action) {
      window.history.replaceState({}, '', '/');
    }

    if (oauthState === 'connected') {
      showToast('🎉 Đã kết nối Google Drive thành công! Ảnh sẽ lưu thẳng vào Drive của anh.');
      if (isAdmin) {
        el('adminModal').classList.remove('hidden');
        document.querySelector('[data-tab="tabDrive"]')?.click();
        const syncRes = await apiJSON('/api/admin/drive/sync', { method: 'POST' }).catch(() => null);
        if (syncRes?.refresh_token) {
          state.latestRefreshToken = syncRes.refresh_token;
          el('refreshTokenExportBox')?.classList.remove('hidden');
        }
        loadAdminDriveStatus();
        reloadPhotos();
      }
    } else if (oauthState === 'need_client_secret') {
      showToast('Google yêu cầu mã Client Secret (GOCSPX-...) cho Web Client này. Anh mở mục Cấu hình nâng cao dán thêm Client Secret nhé!', true);
      if (isAdmin) {
        el('adminModal').classList.remove('hidden');
        document.querySelector('[data-tab="tabDrive"]')?.click();
        const det = el('advancedDriveDetails');
        if (det) det.open = true;
      }
    } else if (oauthState) {
      showToast('Kết nối Google Drive chưa hoàn tất: ' + oauthState, true);
    }

    if (action === 'upload') {
      el('uploadModal').classList.remove('hidden');
    } else if (action === 'album') {
      renderAlbumGrid();
      el('gridModal').classList.remove('hidden');
    }
  }

  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function bootstrap() {
    initTheme();
    initPWA();
    initOwlMascot();
    initAuthForms();
    initCarouselInteractions();
    initLightbox();
    initUploadModal();
    initGridAndMobileDock();
    initAdminPanel();
    initCloseButtons();

    requestAnimationFrame(renderCarouselFrame);

    // Purge any legacy persistent token left in localStorage from older versions
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (_) {}

    // Periodic keep-alive & sliding session renewal every 4 minutes while tab/PWA is open
    setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetch('/healthz', { cache: 'no-store' }).catch(() => {});
        if (state.user) {
          apiJSON('/api/auth/me').catch(() => {});
        }
      }
    }, 4 * 60 * 1000);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.user) {
        apiJSON('/api/auth/me').catch(() => {});
      }
    });

    const params = new URLSearchParams(window.location.search);
    const hasOAuthCallback = params.has('drive_oauth');
    const sessionToken = getSavedToken();

    // Fresh open after closing tab/app: sessionStorage is empty, so clear any lingering browser cookie and require login
    if (!sessionToken && !hasOAuthCallback) {
      fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
      return;
    }

    try {
      const me = await apiJSON('/api/auth/me');
      if (me.authenticated && me.user) {
        state.user = me.user;
        updateDriveBadge(me.drive_ready);
        await enterGallery();
      } else {
        clearAuthToken();
      }
    } catch (_) {}
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
