/* =========================================================================
   KHO ẢNH NỘI BỘ — INTERACTIVE OWL + 60FPS 3D CURVED CAROUSEL + ADMIN DRIVE
   ========================================================================= */

(function () {
  'use strict';

  const state = {
    user: null,
    driveReady: false,
    photos: [],
    activeIndex: 0,
    // Continuous floating scroll offset for smooth 60fps inertia
    scrollPos: 0,
    targetPos: 0,
    velocity: 0,
    isDragging: false,
    dragMoved: false,
    dragStartX: 0,
    dragStartPos: 0,
    lastPointerX: 0,
    lastPointerTime: 0,
    lightboxOpen: false,
    lightboxIndex: 0,
    gridFilterCat: 'ALL',
    cardEls: [],
  };

  // --- DOM Elements ---
  const el = (id) => document.getElementById(id);

  // =========================================================================
  // THEME ENGINE (SYNCHRONIZED DAY/NIGHT ACROSS LOGIN & 3D GALLERY)
  // =========================================================================
  function initTheme() {
    const saved = localStorage.getItem('vault_theme') || 'dark';
    applyTheme(saved);

    el('authThemeToggle').addEventListener('click', toggleTheme);
    el('galleryThemeToggle').addEventListener('click', toggleTheme);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('vault_theme', theme);
    const lbl = el('authThemeLabel');
    if (lbl) {
      lbl.textContent = theme === 'dark' ? 'Ban đêm' : 'Ban ngày';
    }
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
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
  // API FETCH HELPER
  // =========================================================================
  async function apiJSON(url, options = {}) {
    const opts = Object.assign(
      {
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
      },
      options
    );
    const resp = await fetch(url, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `Lỗi kết nối (${resp.status})`);
    }
    return data;
  }

  // =========================================================================
  // 1. INTERACTIVE OWL MASCOT (VIDEO 1 EYE TRACKING + WING COVER + PEEK)
  // =========================================================================
  function initOwlMascot() {
    const owl = el('interactiveOwl');
    const pupilL = el('owlPupilLeft');
    const pupilR = el('owlPupilRight');
    const emailInput = el('loginEmail');
    const pwdInput = el('loginPassword');
    const togglePwdBtn = el('togglePwdBtn');
    const eyeOpenIcon = el('eyeOpenIcon');
    const eyeClosedIcon = el('eyeClosedIcon');

    let isPwdFocused = false;
    let isPwdVisible = false;

    function updateOwlWings() {
      owl.classList.remove('covering-eyes', 'peeking-eyes');
      if (isPwdFocused) {
        if (isPwdVisible) {
          owl.classList.add('peeking-eyes');
        } else {
          owl.classList.add('covering-eyes');
        }
      }
    }

    function lookAtRatio(ratioX, lookDownY) {
      // ratioX from -1 (left) to +1 (right)
      const dx = Math.max(-4.8, Math.min(4.8, ratioX * 4.5));
      const dy = Math.max(-2.5, Math.min(4.5, lookDownY));
      pupilL.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`;
      pupilR.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`;
    }

    function trackEmailCaret() {
      if (isPwdFocused) return;
      const len = (emailInput.value || '').length;
      // Map character index 0..32 to -0.85..+0.95 horizontal pupil movement
      const ratio = Math.min(1, len / 28) * 1.8 - 0.85;
      lookAtRatio(ratio, 3.6);
    }

    emailInput.addEventListener('focus', () => {
      isPwdFocused = false;
      updateOwlWings();
      trackEmailCaret();
    });

    emailInput.addEventListener('input', trackEmailCaret);
    emailInput.addEventListener('keyup', trackEmailCaret);
    emailInput.addEventListener('click', trackEmailCaret);

    emailInput.addEventListener('blur', () => {
      if (!isPwdFocused) {
        lookAtRatio(0, 0);
      }
    });

    pwdInput.addEventListener('focus', () => {
      isPwdFocused = true;
      lookAtRatio(0, 0);
      updateOwlWings();
    });

    pwdInput.addEventListener('blur', () => {
      // Slight delay in case user clicked the show/hide password eye icon
      setTimeout(() => {
        if (document.activeElement !== pwdInput && document.activeElement !== togglePwdBtn) {
          isPwdFocused = false;
          updateOwlWings();
        }
      }, 120);
    });

    togglePwdBtn.addEventListener('click', () => {
      isPwdVisible = !isPwdVisible;
      pwdInput.type = isPwdVisible ? 'text' : 'password';
      eyeOpenIcon.classList.toggle('hidden', isPwdVisible);
      eyeClosedIcon.classList.toggle('hidden', !isPwdVisible);
      isPwdFocused = true;
      pwdInput.focus();
      updateOwlWings();
    });

    // Subtle mouse tracking on auth view when no input is focused
    el('authView').addEventListener('pointermove', (e) => {
      if (isPwdFocused || document.activeElement === emailInput) return;
      const rect = owl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const rx = (e.clientX - cx) / 280;
      const ry = (e.clientY - cy) / 220;
      lookAtRatio(rx, ry * 2.4);
    });

    // Periodic natural blinking
    setInterval(() => {
      if (isPwdFocused) return;
      owl.classList.add('blinking');
      setTimeout(() => owl.classList.remove('blinking'), 170);
    }, 4600);
  }

  // =========================================================================
  // AUTHENTICATION FLOW (LOGIN + PENDING REGISTRATION)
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
    });

    el('switchToLoginBtn').addEventListener('click', () => {
      registerForm.classList.add('hidden');
      loginForm.classList.remove('hidden');
      authHeading.textContent = 'Đăng nhập';
      regFeedbackBox.classList.add('hidden');
    });

    el('forgotHintBtn').addEventListener('click', () => {
      showToast('Vui lòng liên hệ Quản trị viên nội bộ (Admin) để được cấp lại mật khẩu mới nhé!');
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
      state.user = null;
      el('galleryView').classList.add('hidden');
      el('authView').classList.remove('hidden');
      showToast('Đã đăng xuất an toàn.');
    });
  }

  // =========================================================================
  // 2. 3D CURVED CAROUSEL / COVERFLOW ENGINE (VIDEO 2 SIGNATURE ARC)
  // =========================================================================
  function computeCardDimensions() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let cardW = 250;
    let cardH = 335;

    if (vw < 480) {
      cardW = Math.min(205, vw * 0.54);
      cardH = Math.min(275, vh * 0.42);
    } else if (vw < 900) {
      cardW = 225;
      cardH = 300;
    } else {
      cardH = Math.min(365, Math.max(270, vh * 0.47));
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
        if (dist < 0.32) {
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

  // Shortest circular distance so the 3D arc wraps endlessly like Video 2!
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
        // Smooth spring interpolation towards targetPos
        const diff = state.targetPos - state.scrollPos;
        state.scrollPos += diff * 0.115;
        if (Math.abs(diff) < 0.0005) {
          state.scrollPos = state.targetPos;
        }
      }

      const vw = window.innerWidth;
      const isMobile = vw < 640;
      const baseSpacing = isMobile ? vw * 0.36 : Math.min(215, vw * 0.155);
      const visibleRange = Math.min(total / 2 + 0.5, isMobile ? 3.6 : 5.6);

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

        // Concave amphitheater 3D arc math (matching Video 2 curved wing sweep!)
        // Center card (d=0) sits cleanly forward; side cards fan outward and curve inward toward viewer at edges
        const sign = d < 0 ? -1 : 1;
        const spreadX = sign * (Math.pow(absD, 0.91) * baseSpacing + (absD > 0.15 ? sign * 0 : 0));
        const depthZ = absD < 0.8
          ? -absD * 95
          : -76 + Math.pow(absD - 0.8, 1.32) * (isMobile ? 28 : 46);
        const rotY = Math.max(-56, Math.min(56, -d * (isMobile ? 18 : 14.5)));
        const scale = absD < 0.5
          ? 1 - absD * 0.08
          : 0.96 - Math.min(0.18, (absD - 0.5) * 0.035);
        const liftY = Math.pow(absD, 1.4) * -2.2;

        const opacity = absD > visibleRange - 0.8
          ? Math.max(0, (visibleRange - absD) / 0.8)
          : 1;

        card.style.opacity = opacity.toFixed(3);
        card.style.pointerEvents = opacity > 0.15 ? 'auto' : 'none';
        card.style.zIndex = String(100 - Math.round(absD * 15));
        card.style.transform = `translate3d(${spreadX.toFixed(1)}px, ${liftY.toFixed(1)}px, ${depthZ.toFixed(1)}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
        card.classList.toggle('is-center', absD < 0.35);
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
      const curStr = String(idx + 1).padStart(2, '0');
      const totStr = String(total).padStart(2, '0');
      el('carouselCounter').textContent = `${curStr} / ${totStr}`;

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
    }, 95);
  }

  function initCarouselInteractions() {
    const stage = el('carouselStage');

    stage.addEventListener('pointerdown', (e) => {
      if (!state.photos.length) return;
      state.isDragging = true;
      state.dragMoved = false;
      state.dragStartX = e.clientX;
      state.dragStartPos = state.scrollPos;
      state.lastPointerX = e.clientX;
      state.lastPointerTime = performance.now();
      state.velocity = 0;
    });

    window.addEventListener('pointermove', (e) => {
      if (!state.isDragging) return;
      const dx = e.clientX - state.dragStartX;
      if (Math.abs(dx) > 6) {
        state.dragMoved = true;
      }
      const sensitivity = window.innerWidth < 640 ? 150 : 210;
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
      // Apply flick momentum and snap cleanly to nearest integer card
      const momentumCards = -state.velocity * 2.4;
      state.targetPos = Math.round(state.scrollPos + momentumCards);
      setTimeout(() => {
        state.dragMoved = false;
      }, 60);
    };

    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    // Trackpad & mouse wheel horizontal/vertical smooth scrolling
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

    el('prevPhotoBtn').addEventListener('click', () => {
      state.targetPos = Math.round(state.targetPos) - 1;
    });

    el('nextPhotoBtn').addEventListener('click', () => {
      state.targetPos = Math.round(state.targetPos) + 1;
    });

    window.addEventListener('resize', () => {
      if (state.photos.length) computeCardDimensions();
    });

    // Keyboard navigation
    window.addEventListener('keydown', (e) => {
      if (!state.user) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

      if (state.lightboxOpen) {
        if (e.key === 'Escape') closeLightbox();
        if (e.key === 'ArrowLeft') stepLightbox(-1);
        if (e.key === 'ArrowRight') stepLightbox(1);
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
  // 3. LIGHTBOX + FILMSTRIP THUMBNAILS (VIDEO 2 0:09 - 0:17)
  // =========================================================================
  function initLightbox() {
    el('lbCloseBtn').addEventListener('click', closeLightbox);
    el('lightboxBackdrop').addEventListener('click', closeLightbox);
    el('lbPrevBtn').addEventListener('click', () => stepLightbox(-1));
    el('lbNextBtn').addEventListener('click', () => stepLightbox(1));

    el('lbDeleteBtn').addEventListener('click', async () => {
      const photo = state.photos[state.lightboxIndex];
      if (!photo) return;
      if (!confirm(`Xóa ảnh "${photo.title}" khỏi kho chung và Google Drive?`)) return;

      try {
        await apiJSON(`/api/photos/${encodeURIComponent(photo.id)}`, { method: 'DELETE' });
        showToast('Đã xóa ảnh khỏi kho.');
        closeLightbox();
        await reloadPhotos();
      } catch (err) {
        showToast(err.message, true);
      }
    });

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
        if (state.lightboxOpen) {
          renderLightboxSlide(state.lightboxIndex);
        }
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
  // 4. DIRECT WEB & MOBILE UPLOAD (WITH GOOGLE DRIVE SYNC PROGRESS)
  // =========================================================================
  function initUploadModal() {
    const modal = el('uploadModal');
    const fileInput = el('photoFileInput');
    const dropZone = el('dropZone');
    const previewStrip = el('uploadPreviewStrip');

    const openModal = () => modal.classList.remove('hidden');
    el('openUploadBtn').addEventListener('click', openModal);
    el('emptyUploadCta').addEventListener('click', openModal);

    function renderSelectedPreviews(files) {
      previewStrip.innerHTML = '';
      if (!files || !files.length) {
        previewStrip.classList.add('hidden');
        return;
      }
      previewStrip.classList.remove('hidden');
      Array.from(files).slice(0, 8).forEach((file) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
          const img = document.createElement('img');
          img.src = ev.target.result;
          previewStrip.appendChild(img);
        };
        reader.readAsDataURL(file);
      });
    }

    fileInput.addEventListener('change', () => renderSelectedPreviews(fileInput.files));

    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
      if (e.dataTransfer.files?.length) {
        fileInput.files = e.dataTransfer.files;
        renderSelectedPreviews(fileInput.files);
      }
    });

    el('uploadForm').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!fileInput.files || !fileInput.files.length) {
        showToast('Vui lòng chọn ít nhất 1 bức ảnh để tải lên!', true);
        return;
      }

      const formData = new FormData();
      Array.from(fileInput.files).forEach((f) => formData.append('photos', f));
      formData.append('title', el('upTitle').value.trim());
      formData.append('subtitle', el('upSubtitle').value.trim());
      formData.append('category', el('upCategory').value.trim());
      formData.append('description', el('upDescription').value.trim());

      const progWrap = el('uploadProgressWrap');
      const progFill = el('uploadProgressFill');
      const progText = el('uploadProgressText');
      const submitBtn = el('uploadSubmitBtn');

      progWrap.classList.remove('hidden');
      progFill.style.width = '5%';
      progText.textContent = 'Đang tải ảnh lên & đồng bộ Google Drive...';
      submitBtn.disabled = true;

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/photos/upload', true);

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
          previewStrip.innerHTML = '';
          previewStrip.classList.add('hidden');
          modal.classList.add('hidden');

          const count = resp.uploaded?.length || 1;
          if (resp.drive_synced) {
            showToast(`Đã tải lên ${count} ảnh và đồng bộ thẳng lên Google Drive!`);
          } else if (resp.drive_warnings?.length) {
            showToast(`Đã lưu ${count} ảnh trên web (Lưu ý Drive: ${resp.drive_warnings[0]})`, true);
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
  // 5. ALBUM GRID DRAWER (QUICK FILTER & MOBILE JUMP)
  // =========================================================================
  function initGridModal() {
    el('openGridDrawerBtn').addEventListener('click', () => {
      renderAlbumGrid();
      el('gridModal').classList.remove('hidden');
    });

    el('gridSearchInput').addEventListener('input', renderAlbumGrid);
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
      card.addEventListener('click', () => {
        el('gridModal').classList.add('hidden');
        snapToPhotoIndex(idx);
        setTimeout(() => openLightbox(idx), 280);
      });
      grid.appendChild(card);
    });
  }

  // =========================================================================
  // 6. ADMIN PANEL (MEMBER APPROVAL + GOOGLE DRIVE OAUTH2)
  // =========================================================================
  function initAdminPanel() {
    el('openAdminBtn').addEventListener('click', async () => {
      el('adminModal').classList.remove('hidden');
      await Promise.all([loadAdminUsers(), loadAdminDriveStatus()]);
    });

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

    el('connectGoogleOAuthBtn').addEventListener('click', async () => {
      try {
        const res = await apiJSON('/api/admin/drive/oauth-url', {
          method: 'POST',
          body: JSON.stringify({
            client_id: el('gdClientId').value.trim(),
            client_secret: el('gdClientSecret').value.trim(),
            folder_name: el('gdFolderName').value.trim(),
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
        showToast(res.connected ? 'Đã lưu & đồng bộ cấu hình Google Drive!' : 'Đã lưu thông số cấu hình.');
        await loadAdminDriveStatus();
        updateDriveBadge(res.connected);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    el('forceSyncDriveBtn').addEventListener('click', async () => {
      try {
        await apiJSON('/api/admin/drive/sync', { method: 'POST' });
        showToast('Đã đồng bộ toàn bộ tài khoản & danh mục ảnh lên Google Drive!');
        await loadAdminDriveStatus();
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

      const topBadge = el('pendingUsersBadge');
      const tabBadge = el('tabPendingCount');
      [topBadge, tabBadge].forEach((b) => {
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
            const np = prompt(`Nhập mật khẩu mới cho ${u.email} (tối thiểu 6 ký tự):`);
            if (!np) return;
            await patchUser(u.id, { password: np });
            showToast(`Đã cập nhật mật khẩu cho ${u.email}`);
          })
        );

        if (u.id !== state.user.id) {
          actions.appendChild(
            makeActionBtn('Xóa', 'btn-ghost-sm', async () => {
              if (!confirm(`Xóa vĩnh viễn tài khoản ${u.email}?`)) return;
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
        title.textContent = '✅ Đã kết nối Google Drive thành công';
        const acc = d.connected_email ? ` (${d.connected_email})` : '';
        const folderInfo = d.folder_name ? `Thư mục kho chung: "${d.folder_name}"` : '';
        desc.textContent = `Tài khoản Google Drive${acc} đang đồng bộ trực tiếp cả Kho ảnh chung lẫn Danh sách tài khoản thành viên. ${folderInfo}`;
        if (d.folder_url) {
          folderLink.href = d.folder_url;
          folderLink.classList.remove('hidden');
        }
        syncBtn.classList.remove('hidden');
      } else {
        title.textContent = '⚡ Đang chạy ở chế độ Bộ nhớ máy chủ (Chưa gắn Google Drive)';
        desc.textContent =
          'Bạn có thể tải ảnh và trải nghiệm ngay lập tức. Khi đưa lên Google Cloud Run, hãy kết nối Google Drive bên dưới để toàn bộ ảnh gốc & tài khoản được lưu vĩnh viễn trên Google Drive của bạn.';
        folderLink.classList.add('hidden');
        syncBtn.classList.add('hidden');
      }

      if (d.last_sync_error) {
        desc.textContent += ` [Lưu ý đồng bộ gần nhất: ${d.last_sync_error}]`;
      }
    } catch (_) {}
  }

  function updateDriveBadge(connected) {
    state.driveReady = !!connected;
    const badge = el('driveSyncBadge');
    if (connected) {
      badge.textContent = 'Google Drive Sync';
      badge.classList.add('drive-ok');
    } else {
      badge.textContent = 'Local Storage';
      badge.classList.remove('drive-ok');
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
    el('openAdminBtn').classList.toggle('hidden', !isAdmin);

    await reloadPhotos();
    if (isAdmin) {
      loadAdminUsers();
    }

    // Check URL query notification after Google Drive OAuth callback
    const params = new URLSearchParams(window.location.search);
    const oauthState = params.get('drive_oauth');
    if (oauthState) {
      window.history.replaceState({}, '', '/');
      if (oauthState === 'connected') {
        showToast('🎉 Đã kết nối Google Drive thành công! Kho ảnh đã đồng bộ.');
        if (isAdmin) {
          el('adminModal').classList.remove('hidden');
          document.querySelector('[data-tab="tabDrive"]')?.click();
          loadAdminDriveStatus();
        }
      } else {
        showToast('Kết nối Google Drive chưa hoàn tất: ' + oauthState, true);
      }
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
    initOwlMascot();
    initAuthForms();
    initCarouselInteractions();
    initLightbox();
    initUploadModal();
    initGridModal();
    initAdminPanel();
    initCloseButtons();

    requestAnimationFrame(renderCarouselFrame);

    try {
      const me = await apiJSON('/api/auth/me');
      if (me.authenticated && me.user) {
        state.user = me.user;
        updateDriveBadge(me.drive_ready);
        await enterGallery();
      }
    } catch (_) {}
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
