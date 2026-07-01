import { jsx as _jsx } from "react/jsx-runtime";
import * as React from 'react';
import * as THREE from 'three';
import { useHeroAnimationFrame, useHeroAssetGate } from '@crazygl/core';
/* Per-card click handler — string URL (treated as navigation) or function
   (called with the PointerEvent). Empty / undefined = no-op. Mirrors the
   pattern in hero-carousel-of-product-toys. */
function makeClickHandler(prop) {
    return (e) => {
        if (typeof prop === 'function') {
            prop(e);
            return;
        }
        if (typeof prop === 'string' && prop.length > 0) {
            if (typeof window !== 'undefined')
                window.location.href = prop;
            return;
        }
    };
}
function isCardClickable(prop) {
    return typeof prop === 'function' || (typeof prop === 'string' && prop.length > 0);
}
const MAX_CARDS = 8;
const CARD_ASPECT = 0.78; // card width / height (portrait product card)
const CARD_TEX_H = 1024; // composited texture height in px
const CARD_TEX_W = Math.round(CARD_TEX_H * CARD_ASPECT);
const BLUR_PX = 14; // gaussian blur radius for the defocus copy
/* ── Card fragment shader: cross-fade sharp↔blurred by uFocus, dim by the
   same weight, and mask to a rounded rectangle. One material per card so
   each holds its own focus uniform; the program is shared via cache key. ── */
const CARD_VERT = /* glsl */ `
	varying vec2 vUv;
	void main() {
		vUv = uv;
		gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
	}
`;
const CARD_FRAG = /* glsl */ `
	precision highp float;
	varying vec2 vUv;
	uniform sampler2D uSharp;
	uniform sampler2D uBlur;
	uniform float uFocus;        // 0 (side, blurred/dim) .. 1 (front, sharp)
	uniform float uCornerRadius; // relative to card height
	uniform float uAspect;       // card width / height
	uniform vec3  uAccent;       // accent wash on the focus card
	uniform float uDimFloor;     // brightness of fully-defocused cards
	uniform float uOpacity;      // overall alpha multiplier (1 for upright, 0..reflStrength for twin)
	uniform float uReflection;   // 0 = upright card, 1 = reflection twin (enables fade + tint)
	uniform vec3  uFloorTint;    // floor color the reflection blends toward at the far edge

	// Rounded-rect signed distance in card-local space (1 unit = card height).
	float roundedRectAlpha(vec2 uv) {
		vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
		vec2 halfSize = vec2(0.5 * uAspect, 0.5);
		float r = clamp(uCornerRadius, 0.0, min(halfSize.x, halfSize.y));
		vec2 d = abs(p) - (halfSize - vec2(r));
		float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
		float aa = max(fwidth(dist) * 1.4, 1e-4);
		return 1.0 - smoothstep(-aa, aa, dist);
	}

	void main() {
		float f = clamp(uFocus, 0.0, 1.0);
		// Defocus blend: side cards read the blurred copy. Curve so the
		// transition is concentrated near the front (a thin-lens-like CoC
		// that stays small near focus, grows quickly past it).
		float blend = 1.0 - smoothstep(0.35, 1.0, f);
		vec3 sharp = texture2D(uSharp, vUv).rgb;
		vec3 blur  = texture2D(uBlur,  vUv).rgb;
		vec3 col = mix(sharp, blur, blend);

		// Depth dim: defocused cards darken toward uDimFloor.
		float bright = mix(uDimFloor, 1.0, f);
		col *= bright;

		// Subtle warm accent wash that swells on the focus card — sells the
		// "spotlit center" without washing the photo out.
		col += uAccent * (0.05 * f * f);

		float mask = roundedRectAlpha(vUv);
		if (mask <= 0.001) discard;

		// Inner edge sheen — a faint rim just inside the card border gives the
		// card a physical edge instead of a flat decal. Skip on reflections so
		// the rim doesn't read as a glowing seam on the floor.
		vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
		vec2 halfSize = vec2(0.5 * uAspect, 0.5);
		float r = clamp(uCornerRadius, 0.0, min(halfSize.x, halfSize.y));
		vec2 d = abs(p) - (halfSize - vec2(r));
		float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
		float rim = smoothstep(-0.02, 0.0, dist) * (0.18 * f) * (1.0 - uReflection);
		col += rim;

		float alpha = mask * uOpacity;

		if (uReflection > 0.5) {
			// Reflection: fade out toward the far horizon (vUv.y=1 is the end
			// furthest from the product base — see CarouselStage layout note),
			// and tint toward the floor color so the mirror image dissolves
			// into the floor instead of floating as a sharp upside-down decal.
			float horizon = 1.0 - smoothstep(0.0, 0.85, vUv.y);
			// Tint toward floor at the far edge (mostly tinted past mid-height).
			float tintT = smoothstep(0.05, 0.95, vUv.y);
			col = mix(col, uFloorTint, tintT * 0.55);
			// Slight overall desaturation/darken: a real glossy floor returns a
			// dimmer-than-mirror image because the surface is not perfectly
			// specular.
			col *= 0.78;
			alpha *= horizon;
		}

		if (alpha <= 0.002) discard;
		gl_FragColor = vec4(col, alpha);
	}
`;
/* Compose one product card onto a canvas: cover-fit photo, dark gradient
   scrim at the bottom, title + price. Returns the canvas; the caller makes a
   sharp texture from it and a blurred sibling from a blurred copy. */
function drawCard(opts) {
    const W = CARD_TEX_W;
    const H = CARD_TEX_H;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Base fill in case the image is missing / still loading.
    ctx.fillStyle = '#2a2d36';
    ctx.fillRect(0, 0, W, H);
    // Cover-fit the photo (CSS object-fit: cover) — never stretch.
    if (opts.img && opts.img.width > 0 && opts.img.height > 0) {
        const iw = opts.img.width;
        const ih = opts.img.height;
        const imgAspect = iw / ih;
        const boxAspect = W / H;
        let sx = 0, sy = 0, sw = iw, sh = ih;
        if (imgAspect > boxAspect) {
            // Image wider than the card: crop left/right.
            sw = ih * boxAspect;
            sx = (iw - sw) / 2;
        }
        else {
            // Image taller: crop top/bottom.
            sh = iw / boxAspect;
            sy = (ih - sh) / 2;
        }
        ctx.drawImage(opts.img, sx, sy, sw, sh, 0, 0, W, H);
    }
    if (opts.showLabels) {
        // Bottom scrim so text stays legible over any photo.
        const scrimH = H * 0.34;
        const g = ctx.createLinearGradient(0, H - scrimH, 0, H);
        g.addColorStop(0, 'rgba(8,9,12,0)');
        g.addColorStop(0.55, 'rgba(8,9,12,0.55)');
        g.addColorStop(1, 'rgba(8,9,12,0.88)');
        ctx.fillStyle = g;
        ctx.fillRect(0, H - scrimH, W, scrimH);
        const padX = W * 0.075;
        // Title.
        const title = (opts.title || '').trim();
        if (title) {
            let titlePx = Math.round(H * 0.066);
            const family = '"Inter", "Helvetica Neue", system-ui, sans-serif';
            const maxW = W - padX * 2;
            for (let i = 0; i < 12; i++) {
                ctx.font = `600 ${titlePx}px ${family}`;
                if (ctx.measureText(title).width <= maxW)
                    break;
                titlePx = Math.round(titlePx * 0.93);
            }
            ctx.font = `600 ${titlePx}px ${family}`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            ctx.fillStyle = '#f6f7fb';
            ctx.shadowColor = 'rgba(0,0,0,0.5)';
            ctx.shadowBlur = 8;
            ctx.fillText(title, padX, H - H * 0.11);
            ctx.shadowBlur = 0;
        }
        // Price — accent colored, smaller, below the title.
        const price = (opts.price || '').trim();
        if (price) {
            const pricePx = Math.round(H * 0.05);
            ctx.font = `700 ${pricePx}px "Inter", system-ui, sans-serif`;
            ctx.textAlign = 'left';
            ctx.fillStyle = opts.accent;
            ctx.shadowColor = 'rgba(0,0,0,0.5)';
            ctx.shadowBlur = 6;
            ctx.fillText(price, padX, H - H * 0.045);
            ctx.shadowBlur = 0;
        }
    }
    return cv;
}
/* Blur a source canvas into a fresh canvas via ctx.filter — the cheapest
   path to a defocused companion texture (skill: pre-blurred companion). */
function blurCanvas(src, px) {
    const cv = document.createElement('canvas');
    cv.width = src.width;
    cv.height = src.height;
    const ctx = cv.getContext('2d');
    ctx.filter = `blur(${px}px)`;
    ctx.drawImage(src, 0, 0);
    ctx.filter = 'none';
    return cv;
}
/* Soft radial glow texture for the floor pool under the focus card. */
function makeGlowTexture() {
    const S = 256;
    const cv = document.createElement('canvas');
    cv.width = S;
    cv.height = S;
    const ctx = cv.getContext('2d');
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.4, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    return cv;
}
export default function CarouselStage(props) {
    const { rootRef, size, input, reducedMotion, products, productCount, showLabels, curveRadius, cardSpacing, cardCornerRadius, depthFalloff, autoRotateSpeed, reflectionStrength, dragSensitivity, momentumDecay, accentColor, bgTop, bgBottom, } = props;
    // Live-value refs so imperative handlers / rAF read fresh props without
    // re-binding listeners on every slider change.
    const dragSensRef = React.useRef(dragSensitivity);
    const momentumDecayRef = React.useRef(momentumDecay);
    const autoRotateRef = React.useRef(autoRotateSpeed);
    const depthFalloffRef = React.useRef(depthFalloff);
    const reflectionStrengthRef = React.useRef(reflectionStrength);
    const countRef = React.useRef(productCount);
    React.useEffect(() => { dragSensRef.current = dragSensitivity; }, [dragSensitivity]);
    React.useEffect(() => { momentumDecayRef.current = momentumDecay; }, [momentumDecay]);
    React.useEffect(() => { autoRotateRef.current = autoRotateSpeed; }, [autoRotateSpeed]);
    React.useEffect(() => { depthFalloffRef.current = depthFalloff; }, [depthFalloff]);
    React.useEffect(() => { reflectionStrengthRef.current = reflectionStrength; }, [reflectionStrength]);
    React.useEffect(() => { countRef.current = productCount; }, [productCount]);
    // Per-card click props, kept in a ref so the pointer handler reads the
    // latest values without re-binding listeners. Indexed 0..MAX_CARDS-1.
    const clickPropsRef = React.useRef([]);
    clickPropsRef.current = products.slice(0, MAX_CARDS).map((p) => p?.onClick ?? null);
    const canvasRef = React.useRef(null);
    const rendererRef = React.useRef(null);
    const sceneRef = React.useRef(null);
    const cameraRef = React.useRef(null);
    const ringRef = React.useRef(null);
    const cardsRef = React.useRef([]);
    const glowMeshRef = React.useRef(null);
    const glowTexRef = React.useRef(null);
    const floorMeshRef = React.useRef(null);
    // Ring yaw state.
    const ringYawRef = React.useRef(0);
    const angVelRef = React.useRef(0);
    // Click-to-advance target. When set, the ring eases toward snapYawRef.
    const snapActiveRef = React.useRef(false);
    const snapYawRef = React.useRef(0);
    // Auto-rotate re-arm timer (seconds) — paused briefly after interaction.
    const autoIdleRef = React.useRef(0);
    // Smooth ramp 0..1 applied to auto-rotation. Pinned to 0 while the idle
    // timer is active, eases up to 1 after the timer expires so the rotation
    // resumes from rest instead of snapping back to full speed.
    const autoRampRef = React.useRef(1);
    const dragRef = React.useRef({
        active: false,
        moved: false,
        startX: 0,
        startY: 0,
        startYaw: 0,
        lastX: 0,
        lastT: 0,
        lastVel: 0,
        pointerId: -1,
    });
    const [stageReady, setStageReady] = React.useState(false);
    // Hold the hero "not ready" until every required product IMAGE has settled
    // (loaded or errored). These images are composited into a 2D canvas that
    // becomes a THREE.CanvasTexture — the DOM never sees them, so we gate
    // readiness on them explicitly.
    const [assetReady, setAssetReady] = React.useState(false);
    useHeroAssetGate(assetReady);
    // Load generation: increments each mount so a StrictMode double-mount's
    // stale in-flight image loads can't apply to the live scene.
    const genRef = React.useRef(0);
    // Image prefetch cache (URL → Image). Downloads are kicked off on mount in
    // parallel with renderer / three.js init so the network fetch overlaps WebGL
    // setup instead of waiting for stageReady. The texture-build effect reuses
    // these Image objects so compose() can use an already-decoded photo.
    const imgCacheRef = React.useRef(new Map());
    const prefetchImage = React.useCallback((url) => {
        if (!url)
            return null;
        const cache = imgCacheRef.current;
        const existing = cache.get(url);
        if (existing)
            return existing;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.decoding = 'async';
        img.src = url;
        cache.set(url, img);
        return img;
    }, []);
    // Kick off all product image downloads as early as possible (parallel with
    // the renderer init effect below), so they're in flight before stageReady.
    React.useEffect(() => {
        const n = Math.max(3, Math.min(MAX_CARDS, Math.round(productCount)));
        // Gate readiness on every required image settling (load OR error). Empty
        // url slots count as already settled so the gate can never hang. We use
        // addEventListener (not img.onload/onerror) so the texture-compose flow
        // below can still attach its own onload without clobbering the gate.
        let cancelled = false;
        let remaining = n;
        const settle = () => {
            remaining -= 1;
            if (!cancelled && remaining <= 0)
                setAssetReady(true);
        };
        for (let i = 0; i < n; i++) {
            const url = products[i]?.image || '';
            if (!url) {
                settle();
                continue;
            }
            const img = prefetchImage(url);
            if (!img) {
                settle();
                continue;
            }
            if (img.complete) {
                // Already finished (decoded OR errored — a cached error leaves
                // complete=true with naturalWidth=0 and won't re-fire an event).
                settle();
            }
            else {
                const onDone = () => {
                    img.removeEventListener('load', onDone);
                    img.removeEventListener('error', onDone);
                    settle();
                };
                img.addEventListener('load', onDone);
                img.addEventListener('error', onDone);
            }
        }
        if (n <= 0)
            setAssetReady(true);
        return () => { cancelled = true; };
    }, [products, productCount, prefetchImage]);
    /* ── Renderer + scene init (one-shot) ─────────────────────────────── */
    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        genRef.current += 1;
        const myGen = genRef.current;
        const renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: true,
            alpha: true,
            premultipliedAlpha: false,
            powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.05;
        renderer.setClearColor(0x000000, 0);
        rendererRef.current = renderer;
        const scene = new THREE.Scene();
        scene.background = null; // CSS provides the page bg; canvas stays clear.
        sceneRef.current = scene;
        const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
        camera.position.set(0, 0.35, 7.4);
        camera.lookAt(0, 0.05, 0);
        cameraRef.current = camera;
        const ring = new THREE.Group();
        scene.add(ring);
        ringRef.current = ring;
        // Shared geometry for all cards — unit plane, scaled per card.
        const planeGeom = new THREE.PlaneGeometry(CARD_ASPECT, 1);
        for (let i = 0; i < MAX_CARDS; i++) {
            const uniforms = {
                uSharp: { value: null },
                uBlur: { value: null },
                uFocus: { value: 0 },
                uCornerRadius: { value: cardCornerRadius },
                uAspect: { value: CARD_ASPECT },
                uAccent: { value: new THREE.Color(accentColor) },
                uDimFloor: { value: 0.4 },
                uOpacity: { value: 1 },
                uReflection: { value: 0 },
                uFloorTint: { value: new THREE.Color(bgBottom) },
            };
            const mat = new THREE.ShaderMaterial({
                vertexShader: CARD_VERT,
                fragmentShader: CARD_FRAG,
                uniforms,
                transparent: true,
                depthWrite: false,
                side: THREE.DoubleSide,
            });
            mat.customProgramCacheKey = () => 'crazygl-collection-card';
            const card = new THREE.Mesh(planeGeom, mat);
            card.renderOrder = 2;
            // Mirrored reflection twin — shares the textures, separate uniforms
            // so its opacity can fade independently of the upright card.
            const reflUniforms = {
                uSharp: { value: null },
                uBlur: { value: null },
                uFocus: { value: 0 },
                uCornerRadius: { value: cardCornerRadius },
                uAspect: { value: CARD_ASPECT },
                uAccent: { value: new THREE.Color(accentColor) },
                uDimFloor: { value: 0.4 },
                uOpacity: { value: 0.4 },
                uReflection: { value: 1 },
                uFloorTint: { value: new THREE.Color(bgBottom) },
            };
            const reflMat = new THREE.ShaderMaterial({
                vertexShader: CARD_VERT,
                fragmentShader: CARD_FRAG,
                uniforms: reflUniforms,
                transparent: true,
                depthWrite: false,
                side: THREE.DoubleSide,
            });
            reflMat.customProgramCacheKey = () => 'crazygl-collection-card';
            const reflect = new THREE.Mesh(planeGeom, reflMat);
            reflect.renderOrder = 1;
            // Flip vertically (scale.y = -1) so the twin is a true mirror.
            reflect.scale.y = -1;
            const group = new THREE.Group();
            group.add(card);
            group.add(reflect);
            ring.add(group);
            cardsRef.current.push({
                group,
                card,
                reflect,
                mat,
                reflMat,
                sharpTex: null,
                blurTex: null,
                img: null,
                key: '',
                focus: 0,
            });
        }
        // Floor accent glow (soft additive plane on the floor).
        const glowCanvas = makeGlowTexture();
        const glowTex = new THREE.CanvasTexture(glowCanvas);
        glowTex.colorSpace = THREE.SRGBColorSpace;
        glowTex.minFilter = THREE.LinearFilter;
        glowTex.magFilter = THREE.LinearFilter;
        glowTexRef.current = glowTex;
        const glowMat = new THREE.MeshBasicMaterial({
            map: glowTex,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            color: new THREE.Color(accentColor),
            opacity: 0.5,
        });
        const glow = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 5.2), glowMat);
        glow.rotation.x = -Math.PI / 2;
        glow.position.set(0, -1.02, 1.4);
        glow.renderOrder = 0;
        scene.add(glow);
        glowMeshRef.current = glow;
        // Floor plane — a dark glossy gradient so reflections sit on a surface,
        // not in mid-air. A simple vertical-fade ShaderMaterial.
        const floorMat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            uniforms: {
                uTop: { value: new THREE.Color(bgTop) },
                uBot: { value: new THREE.Color(bgBottom) },
            },
            vertexShader: /* glsl */ `
				varying vec2 vUv;
				void main() {
					vUv = uv;
					gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
				}
			`,
            fragmentShader: /* glsl */ `
				precision highp float;
				varying vec2 vUv;
				uniform vec3 uTop;
				uniform vec3 uBot;
				void main() {
					// Fade out toward the far edge and the sides so the floor
					// melts into the background — no hard rectangle.
					float distC = length((vUv - 0.5) * vec2(1.1, 1.3));
					float a = smoothstep(0.62, 0.0, distC);
					vec3 col = mix(uBot, uTop, vUv.y);
					gl_FragColor = vec4(col, a * 0.9);
				}
			`,
        });
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), floorMat);
        floor.rotation.x = -Math.PI / 2;
        floor.position.set(0, -1.02, 0.5);
        floor.renderOrder = -1;
        scene.add(floor);
        floorMeshRef.current = floor;
        setStageReady(true);
        return () => {
            // Invalidate any in-flight loads belonging to this generation.
            if (genRef.current === myGen)
                genRef.current += 1;
            for (const c of cardsRef.current) {
                c.mat.dispose();
                c.reflMat.dispose();
                c.sharpTex?.dispose();
                c.blurTex?.dispose();
                if (c.img)
                    c.img.onload = null;
            }
            cardsRef.current.length = 0;
            planeGeom.dispose();
            glowTexRef.current?.dispose();
            glowMeshRef.current?.material?.dispose?.();
            glowMeshRef.current?.geometry?.dispose?.();
            floorMeshRef.current?.material?.dispose?.();
            floorMeshRef.current?.geometry?.dispose?.();
            renderer.dispose();
            rendererRef.current = null;
            sceneRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    /* ── Resize ───────────────────────────────────────────────────────── */
    React.useEffect(() => {
        const renderer = rendererRef.current;
        const camera = cameraRef.current;
        if (!renderer || !camera)
            return;
        const w = Math.max(1, Math.floor(size.width));
        const h = Math.max(1, Math.floor(size.height));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    }, [size.width, size.height]);
    /* ── Build / update card textures when product data changes ────────── */
    React.useEffect(() => {
        if (!stageReady)
            return;
        const cards = cardsRef.current;
        if (cards.length === 0)
            return;
        const myGen = genRef.current;
        const accent = accentColor;
        const n = Math.max(3, Math.min(MAX_CARDS, Math.round(productCount)));
        for (let i = 0; i < MAX_CARDS; i++) {
            const c = cards[i];
            if (!c)
                continue;
            c.group.visible = i < n;
            if (i >= n)
                continue;
            const slot = products[i] || products[0];
            const key = `${slot.image}|${slot.title}|${slot.price}|${showLabels ? 1 : 0}`;
            if (c.key === key && c.sharpTex)
                continue;
            c.key = key;
            // (Re)build the composited card. We need the image loaded first;
            // draw a placeholder immediately, then upgrade when it arrives.
            const compose = (img) => {
                if (genRef.current !== myGen)
                    return; // stale mount
                const cardCanvas = drawCard({
                    img,
                    title: slot.title,
                    price: slot.price,
                    showLabels,
                    accent,
                });
                const blurCv = blurCanvas(cardCanvas, BLUR_PX);
                const sharp = new THREE.CanvasTexture(cardCanvas);
                sharp.colorSpace = THREE.SRGBColorSpace;
                sharp.minFilter = THREE.LinearMipmapLinearFilter;
                sharp.magFilter = THREE.LinearFilter;
                sharp.generateMipmaps = true;
                sharp.anisotropy = 8;
                const blur = new THREE.CanvasTexture(blurCv);
                blur.colorSpace = THREE.SRGBColorSpace;
                blur.minFilter = THREE.LinearFilter;
                blur.magFilter = THREE.LinearFilter;
                blur.generateMipmaps = false;
                c.sharpTex?.dispose();
                c.blurTex?.dispose();
                c.sharpTex = sharp;
                c.blurTex = blur;
                c.mat.uniforms.uSharp.value = sharp;
                c.mat.uniforms.uBlur.value = blur;
                c.reflMat.uniforms.uSharp.value = sharp;
                c.reflMat.uniforms.uBlur.value = blur;
                c.mat.needsUpdate = true;
                c.reflMat.needsUpdate = true;
            };
            const url = slot.image || '';
            // Reuse the prefetched image (download already in flight from the
            // mount effect). If it's already decoded, compose with it directly;
            // otherwise draw a placeholder now and upgrade on load.
            const img = url ? prefetchImage(url) : null;
            if (img && img.complete && img.naturalWidth > 0) {
                c.img = img;
                compose(img);
            }
            else {
                // Draw placeholder right away (no image) so cards aren't blank.
                compose(c.img && c.img.complete ? c.img : null);
                if (img) {
                    img.onload = () => {
                        if (genRef.current !== myGen)
                            return;
                        c.img = img;
                        compose(img);
                    };
                    img.onerror = () => {
                        // Leave placeholder; no crash.
                    };
                }
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stageReady, products, productCount, showLabels, accentColor]);
    /* ── Ring layout (positions / facing) — no geometry rebuild ───────── */
    React.useEffect(() => {
        if (!stageReady)
            return;
        const cards = cardsRef.current;
        if (cards.length === 0)
            return;
        const n = Math.max(3, Math.min(MAX_CARDS, Math.round(productCount)));
        const R = curveRadius;
        // Card height: a fixed base (so the framing stays stable across radius /
        // count changes) scaled by cardSpacing. We also cap it so the card
        // WIDTH never exceeds the chord between adjacent ring slots (which would
        // overlap neighbors). chord = 2R·sin(π/n); maxCardW must fit in it.
        const BASE_CARD_H = 1.95;
        let cardH = BASE_CARD_H * cardSpacing;
        const chord = 2 * R * Math.sin(Math.PI / n);
        const maxCardW = chord * 0.96;
        if (CARD_ASPECT * cardH > maxCardW)
            cardH = maxCardW / CARD_ASPECT;
        const FLOOR_Y = -1.02;
        for (let i = 0; i < MAX_CARDS; i++) {
            const c = cards[i];
            if (!c)
                continue;
            c.group.visible = i < n;
            if (i >= n)
                continue;
            const theta = (i / n) * Math.PI * 2;
            const x = Math.sin(theta) * R;
            const z = Math.cos(theta) * R;
            c.group.position.set(x, 0, z);
            // Face outward (radially). outward = (sinθ, 0, cosθ); plane normal
            // is +Z, so yaw = atan2(sinθ, cosθ) = θ.
            c.group.rotation.set(0, theta, 0);
            c.card.scale.set(cardH, cardH, 1); // PlaneGeometry already CARD_ASPECT wide
            // The card center sits at world y = 0; its bottom edge at -cardH/2.
            c.card.position.set(0, 0, 0);
            // Reflection twin: positioned so it mirrors across the floor plane.
            // The card group is at y=0 (world), bottom edge at -cardH/2. The
            // floor sits at FLOOR_Y. Mirror the card through y=FLOOR_Y:
            //   reflectedCenterY = 2*FLOOR_Y - 0 = 2*FLOOR_Y (group is at y=0).
            // We place the twin inside the same group (group y=0), so local y:
            //   localReflCenter = 2*FLOOR_Y. scale.y=-1 already flips it.
            c.reflect.scale.set(cardH, -cardH, 1);
            c.reflect.position.set(0, 2 * FLOOR_Y, 0);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stageReady, productCount, curveRadius, cardSpacing]);
    /* ── Corner radius live-update ────────────────────────────────────── */
    React.useEffect(() => {
        for (const c of cardsRef.current) {
            c.mat.uniforms.uCornerRadius.value = cardCornerRadius;
            c.reflMat.uniforms.uCornerRadius.value = cardCornerRadius;
        }
    }, [cardCornerRadius]);
    /* ── Accent / bg live-update ──────────────────────────────────────── */
    React.useEffect(() => {
        for (const c of cardsRef.current) {
            c.mat.uniforms.uAccent.value.set(accentColor);
            c.reflMat.uniforms.uAccent.value.set(accentColor);
            // Reflection tints toward the floor's bottom color at the horizon,
            // so the mirror image dissolves into the floor instead of floating
            // as a sharp upside-down decal.
            c.mat.uniforms.uFloorTint.value.set(bgBottom);
            c.reflMat.uniforms.uFloorTint.value.set(bgBottom);
        }
        const glowMat = glowMeshRef.current?.material;
        glowMat?.color.set(accentColor);
        const floorMat = floorMeshRef.current?.material;
        if (floorMat) {
            floorMat.uniforms.uTop.value.set(bgTop);
            floorMat.uniforms.uBot.value.set(bgBottom);
        }
    }, [accentColor, bgTop, bgBottom]);
    /* ── Drag + click handlers ────────────────────────────────────────── */
    React.useEffect(() => {
        const el = rootRef?.current;
        if (!el)
            return;
        const onDown = (e) => {
            if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse')
                return;
            const d = dragRef.current;
            d.active = true;
            d.moved = false;
            d.startX = e.clientX;
            d.startY = e.clientY;
            d.startYaw = ringYawRef.current;
            d.lastX = e.clientX;
            d.lastT = performance.now();
            d.lastVel = 0;
            d.pointerId = e.pointerId;
            angVelRef.current = 0;
            snapActiveRef.current = false;
            el.setAttribute('data-dragging', 'true');
            try {
                el.setPointerCapture(e.pointerId);
            }
            catch { /* non-fatal */ }
        };
        const onMove = (e) => {
            const d = dragRef.current;
            if (!d.active || e.pointerId !== d.pointerId)
                return;
            const rect = el.getBoundingClientRect();
            const canvasW = Math.max(1, rect.width);
            const dx = e.clientX - d.startX;
            const dy = e.clientY - d.startY;
            if (Math.hypot(dx, dy) > 5)
                d.moved = true;
            const sens = dragSensRef.current;
            ringYawRef.current = d.startYaw + (dx / canvasW) * sens * Math.PI * 2;
            const now = performance.now();
            const dt = Math.max(1, now - d.lastT) / 1000;
            const stepYaw = ((e.clientX - d.lastX) / canvasW) * sens * Math.PI * 2;
            const instVel = stepYaw / dt;
            d.lastVel = d.lastVel * 0.5 + instVel * 0.5;
            d.lastX = e.clientX;
            d.lastT = now;
        };
        const endDrag = (e) => {
            const d = dragRef.current;
            if (!d.active || (e.pointerId !== d.pointerId && e.pointerId !== -1))
                return;
            d.active = false;
            el.removeAttribute('data-dragging');
            try {
                if (e.pointerId !== -1)
                    el.releasePointerCapture(e.pointerId);
            }
            catch { /* non-fatal */ }
            if (!d.moved) {
                // A tap, not a drag → click-to-advance + fire the per-card
                // click handler (if any) for that card.
                const idx = pickCardAt(e.clientX, e.clientY);
                if (idx >= 0) {
                    advanceToFront(idx);
                    const cb = clickPropsRef.current[idx];
                    if (isCardClickable(cb))
                        makeClickHandler(cb)(e);
                }
                autoIdleRef.current = 2.5; // pause auto-rotate briefly after a tap
                return;
            }
            // Drag release → momentum.
            const v = Math.max(-40, Math.min(40, d.lastVel));
            angVelRef.current = v;
            autoIdleRef.current = 2.5;
        };
        // Hover cursor: pointer when over a card with a click handler. Runs
        // independently of drag state so the cursor is correct even when not
        // dragging. While dragging we always show grabbing (data-dragging
        // styles handle that).
        const onHover = (e) => {
            if (dragRef.current.active)
                return;
            const idx = pickCardAt(e.clientX, e.clientY);
            const clickable = idx >= 0 && isCardClickable(clickPropsRef.current[idx]);
            el.style.cursor = clickable ? 'pointer' : '';
        };
        const onLeave = () => {
            el.style.cursor = '';
        };
        el.addEventListener('pointerdown', onDown);
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointermove', onHover);
        el.addEventListener('pointerleave', onLeave);
        el.addEventListener('pointerup', endDrag);
        el.addEventListener('pointercancel', endDrag);
        return () => {
            el.removeEventListener('pointerdown', onDown);
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointermove', onHover);
            el.removeEventListener('pointerleave', onLeave);
            el.removeEventListener('pointerup', endDrag);
            el.removeEventListener('pointercancel', endDrag);
            el.removeAttribute('data-dragging');
            el.style.cursor = '';
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rootRef]);
    // Raycast a screen point to the nearest visible card; returns its index.
    const raycasterRef = React.useRef(null);
    if (!raycasterRef.current)
        raycasterRef.current = new THREE.Raycaster();
    const ndcRef = React.useRef(new THREE.Vector2());
    function pickCardAt(clientX, clientY) {
        const canvas = canvasRef.current;
        const camera = cameraRef.current;
        const raycaster = raycasterRef.current;
        if (!canvas || !camera || !raycaster)
            return -1;
        const rect = canvas.getBoundingClientRect();
        const ndc = ndcRef.current;
        ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(ndc, camera);
        const n = Math.max(3, Math.min(MAX_CARDS, Math.round(countRef.current)));
        const targets = [];
        for (let i = 0; i < n; i++) {
            const c = cardsRef.current[i];
            if (c && c.group.visible)
                targets.push(c.card);
        }
        const hits = raycaster.intersectObjects(targets, false);
        if (hits.length === 0)
            return -1;
        const obj = hits[0].object;
        return cardsRef.current.findIndex((c) => c.card === obj);
    }
    // Snap the ring so card `idx` reaches the front (world angle 0). The card's
    // world angle is θ_idx + ringYaw; we want that ≡ 0 (mod 2π). Choose the
    // shortest signed delta so the snap takes the nearest path.
    function advanceToFront(idx) {
        const n = Math.max(3, Math.min(MAX_CARDS, Math.round(countRef.current)));
        const theta = (idx / n) * Math.PI * 2;
        // We want ringYaw such that (theta + ringYaw) ≡ 0 → ringYaw = -theta.
        // But ring keeps spinning; pick the target nearest the current yaw.
        const targetBase = -theta;
        const cur = ringYawRef.current;
        const twoPi = Math.PI * 2;
        let delta = ((targetBase - cur) % twoPi + twoPi) % twoPi;
        if (delta > Math.PI)
            delta -= twoPi;
        snapYawRef.current = cur + delta;
        snapActiveRef.current = true;
        angVelRef.current = 0;
    }
    /* ── Animation loop ───────────────────────────────────────────────── */
    useHeroAnimationFrame(rootRef, ({ delta, elapsed }) => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        const ring = ringRef.current;
        const cards = cardsRef.current;
        if (!renderer || !scene || !camera || !ring)
            return;
        const dt = Math.min(0.05, Math.max(0.0001, delta || 0.016));
        const motion = !reducedMotion;
        const n = Math.max(3, Math.min(MAX_CARDS, Math.round(countRef.current)));
        const drag = dragRef.current;
        // Auto-idle countdown (pause auto-rotate briefly after interaction).
        if (autoIdleRef.current > 0)
            autoIdleRef.current = Math.max(0, autoIdleRef.current - dt);
        // Drive the auto-rotate ramp: pinned to 0 while idle holds it or while
        // the user is actively dragging, eases up to 1 over ~0.9s once both
        // release — gives a smooth take-off when auto-rotation resumes.
        if (autoIdleRef.current > 0 || drag.active) {
            autoRampRef.current = 0;
        }
        else {
            autoRampRef.current += (1 - autoRampRef.current) * (1 - Math.exp(-dt / 0.9));
            if (autoRampRef.current > 0.999)
                autoRampRef.current = 1;
        }
        if (snapActiveRef.current) {
            // Ease toward the snap target (click-to-advance). Critically-ish
            // damped exponential approach.
            const cur = ringYawRef.current;
            const k = 1 - Math.exp(-dt / 0.18);
            ringYawRef.current = cur + (snapYawRef.current - cur) * k;
            if (Math.abs(snapYawRef.current - ringYawRef.current) < 0.0015) {
                ringYawRef.current = snapYawRef.current;
                snapActiveRef.current = false;
            }
        }
        else if (!drag.active) {
            // Continuous catalog rotation + momentum, both paused under reduced
            // motion / while the auto-idle timer holds the auto-rotate.
            if (motion && autoIdleRef.current <= 0) {
                // Calibrated so autoRotateSpeed=0.2 → one revolution per ~30s.
                // ω(rad/s) = autoRotate · (2π/30) / 0.2 = autoRotate · (π/3).
                // Multiplied by autoRampRef so resumption after a drag eases up
                // from rest instead of snapping to full speed.
                ringYawRef.current += autoRotateRef.current * autoRampRef.current * (Math.PI / 3) * dt;
            }
            ringYawRef.current += angVelRef.current * dt;
            const decay = Math.max(0, Math.min(0.999, momentumDecayRef.current));
            angVelRef.current *= Math.pow(decay, dt * 60);
            if (Math.abs(angVelRef.current) < 0.0005)
                angVelRef.current = 0;
        }
        ring.rotation.y = ringYawRef.current;
        // Pointer parallax — small camera sway around the look-at.
        const ix = (input?.x ?? 0.5) - 0.5;
        const iy = (input?.y ?? 0.5) - 0.5;
        const targetX = ix * 0.5;
        const targetY = 0.35 - iy * 0.3;
        const camLerp = 1 - Math.exp(-dt * 4.0);
        camera.position.x += (targetX - camera.position.x) * camLerp;
        camera.position.y += (targetY - camera.position.y) * camLerp;
        camera.lookAt(0, 0.1, 0);
        // Per-card focus weight from angular distance to the front.
        const df = depthFalloffRef.current;
        const sideScale = 1 - 0.32 * df; // side cards shrink up to 32%
        const dimFloor = 1 - 0.62 * df; // side cards dim toward this
        const reflStrength = reflectionStrengthRef.current;
        const lerpK = 1 - Math.pow(1 - 0.16, dt * 60);
        let frontFocus = 0;
        for (let i = 0; i < n; i++) {
            const c = cards[i];
            if (!c)
                continue;
            const theta = (i / n) * Math.PI * 2;
            const worldAngle = theta + ringYawRef.current;
            // Raw angular cosine (1 front → 0 sides), then sharpened so the
            // single front-most card clearly dominates over its 60° neighbours
            // (cos 60° = 0.5 would otherwise leave the neighbour half-focused).
            // The sharpening exponent grows with depthFalloff: at df=0 it's a
            // gentle 1.4, at df=1 a punchy 3.0 single-focus catalog.
            const cosA = Math.max(0, Math.cos(worldAngle));
            const sharpExp = 1.4 + 1.6 * df;
            const w = Math.pow(cosA, sharpExp);
            c.focus += (w - c.focus) * lerpK;
            const f = c.focus;
            if (f > frontFocus)
                frontFocus = f;
            // Scale: front card full size, sides shrink. `f` is already
            // angularly sharpened above, so a plain (un-squared) ramp gives a
            // smooth-but-decisive size falloff.
            const s = sideScale + (1 - sideScale) * f;
            c.group.scale.setScalar(s);
            // Front card lifts toward the camera in Z a touch (within the group
            // frame this is local +Z = outward, which IS toward the camera at
            // the front) so it separates from the ring.
            c.card.position.z = 0.12 * f;
            c.reflect.position.z = 0.12 * f;
            // Push shader focus uniforms.
            c.mat.uniforms.uFocus.value = f;
            c.mat.uniforms.uDimFloor.value = dimFloor;
            // Reflection reads as slightly defocused (a real glossy floor is
            // not a perfect mirror) — bias focus down so it samples more of
            // the blurred companion texture.
            c.reflMat.uniforms.uFocus.value = f * 0.55;
            c.reflMat.uniforms.uDimFloor.value = dimFloor;
            // Reflection opacity: driven by the floorReflection slider × this
            // card's focus (front reflection strongest). ShaderMaterial.opacity
            // isn't auto-applied by custom shaders, so route it through a
            // uniform that the shader multiplies into alpha.
            c.reflMat.uniforms.uOpacity.value = reflStrength * (0.35 + 0.65 * f);
            c.reflect.visible = reflStrength > 0.001;
        }
        // Floor accent glow tracks the focus intensity + a gentle breathe.
        const glowMat = glowMeshRef.current?.material;
        if (glowMat) {
            const breathe = motion ? 0.06 * Math.sin(elapsed * 0.8) : 0;
            glowMat.opacity = (0.32 + 0.28 * frontFocus) + breathe;
        }
        renderer.render(scene, camera);
    });
    return (_jsx("canvas", { ref: canvasRef, className: "crazygl-collection-canvas", "aria-hidden": "true" }));
}
