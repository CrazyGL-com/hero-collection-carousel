import * as React from 'react';
import CrazyGLWrapper, {
	useContent,
	useHeroReady,
	type HeroComponentProps,
} from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';

/* ─────────────────────────────────────────────────────────────────────────
   Ecommerce Collection Carousel — a curved 3D ring of product cards.

   This is a SCENE, not a single shader → Three.js. Each product is an
   image-textured plane (with title + price composited into the texture in
   canvas2D, cover-fit so the photo never stretches). The cards live on a
   horizontal ring; the ring rotates around Y. The card whose ring angle is
   closest to "facing the camera" is the focus: it's largest, sharpest,
   brightest. As a card rotates toward the sides it shrinks, dims, and
   depth-blurs (we approximate DoF with a pre-blurred companion texture
   cross-faded by an angular focus weight) — a catalog-browsing falloff.

   Physics / model statement
     - Ring layout: card i sits at base angle θ_i = (i/N)·2π on a circle of
       radius R in the XZ plane, centered at the origin. The ring group
       rotates by ringYaw around Y; the world angle of card i is θ_i+ringYaw.
       Each card's plane normal points radially OUTWARD, so a card at world
       angle 0 (nearest the camera on +Z) faces the viewer head-on.
     - Focus weight is a continuous angular cosine:
         w_i = max(0, cos(worldAngle_i))      (1 at front, →0 at the sides)
       scale = mix(sideScale, 1, w^p), brightness = mix(dim, 1, w),
       depth-blur = 1 - w (cross-fade sharp↔blurred texture). This is a
       depth-of-field falloff keyed to angular distance from the focal plane
       — analogous to a thin-lens circle-of-confusion growing with defocus
       distance, but computed analytically rather than ray-traced.
     - Auto-rotation: ringYaw += 2π·autoRotateSpeed·dt — a slow catalog
       browse. Paused under reducedMotion. (Acceptable autonomous motion:
       the carousel concept IS rotation.)
     - Drag-with-momentum: pointer Δx → ringYaw; on release the sampled
       angular velocity decays as ω·momentumDecay^(dt·60) (frame-rate
       independent). See skill "Drag-with-momentum pattern".
     - Click-to-advance: clicking a side card snaps the ring so that card
       reaches the front (shortest signed angular path), re-arming the auto
       timer. See skill "Click-to-advance pattern".
     - Floor reflection: each card has a mirrored twin below the floor plane
       (y reflected through y=0), fading with distance from the floor and
       multiplied by reflectionStrength. A real geometric mirror image, not
       a fake gradient. A soft accent glow plane sits on the floor under the
       focus card.

   Coordinate spaces (see CarouselStage shader header for the GLSL block):
     world      — three world units. Ring at origin; camera at (0, 0.35, 6.2)
                  looking at (0, 0.1, 0). Heading copy centers vertically in
                  the canvas; the focus card centroid sits at ~y=0.1 so the
                  subject and the headline overlap (skill rule).
     ringLocal  — inside the ring group: card i at (R·sinθ, 0, R·cosθ), so
                  θ=0 is on +Z toward the camera.
     u_input    — wrapper pointer 0..1 (top-left origin); drives a small
                  camera parallax sway.

   References
     - Three.js MeshBasicMaterial / texture sampling.
     - Skill catalog: image cover-fit, drag-with-momentum, click-to-advance.
     - a curved "coverflow"-style carousel layout (angular focus falloff).
   ───────────────────────────────────────────────────────────────────────── */

const CarouselStage = React.lazy(() => import('./CarouselStage'));

type ContentAlign = 'start' | 'center' | 'end';

interface ProductSlot {
	image: string;
	title: string;
	price: string;
	onClick: string | ((e: any) => void) | undefined | null;
}

function CollectionCarouselHero(props: HeroComponentProps) {
	const {
		size,
		input,
		seed,
		reducedMotion,
		rootRef,

		productCount = 6,

		product1Image = 'https://crazygl.com/samples/nature1.avif',
		product1Title = 'Coastal Linen',
		product1Price = '$128',
		product2Image = 'https://crazygl.com/samples/nature2.avif',
		product2Title = 'Forest Wool',
		product2Price = '$164',
		product3Image = 'https://crazygl.com/samples/nature3.avif',
		product3Title = 'Desert Cotton',
		product3Price = '$96',
		product4Image = 'https://crazygl.com/samples/nature4.avif',
		product4Title = 'Alpine Down',
		product4Price = '$212',
		product5Image = 'https://crazygl.com/samples/nature5.avif',
		product5Title = 'Harbor Canvas',
		product5Price = '$148',
		product6Image = 'https://crazygl.com/samples/texture1.avif',
		product6Title = 'Stone Weave',
		product6Price = '$176',
		product7Image = 'https://crazygl.com/samples/texture2.avif',
		product7Title = 'Slate Knit',
		product7Price = '$132',
		product8Image = 'https://crazygl.com/samples/texture3.avif',
		product8Title = 'Amber Hide',
		product8Price = '$198',

		// Per-card click handlers — string URL (customizer-friendly) or function (code).
		onCard1Click,
		onCard2Click,
		onCard3Click,
		onCard4Click,
		onCard5Click,
		onCard6Click,
		onCard7Click,
		onCard8Click,

		showLabels = true,

		curveRadius = 3.1,
		cardSpacing = 1.0,
		cardCornerRadius = 0.06,
		depthFalloff = 0.6,
		autoRotateSpeed = 0.07,
		reflectionStrength = 0.4,

		dragSensitivity = 1.0,
		momentumDecay = 0.94,

		accentColor = '#e8b06a',
		bgTop = '#1b1d24',
		bgBottom = '#0a0b0f',

		// Layout (auto-injected fields still arrive as props).
		contentAlign = 'start' as ContentAlign,
		paddingX = 64,
		paddingY = 48,
	} = props as any;

	const content = useContent(props);
	useHeroReady(props);
	const [mounted, setMounted] = React.useState(false);
	React.useEffect(() => setMounted(true), []);

	// All eight slots, pre-collected. The stage uses the first `productCount`.
	const products = React.useMemo<ProductSlot[]>(
		() => [
			{ image: product1Image, title: product1Title, price: product1Price, onClick: onCard1Click },
			{ image: product2Image, title: product2Title, price: product2Price, onClick: onCard2Click },
			{ image: product3Image, title: product3Title, price: product3Price, onClick: onCard3Click },
			{ image: product4Image, title: product4Title, price: product4Price, onClick: onCard4Click },
			{ image: product5Image, title: product5Title, price: product5Price, onClick: onCard5Click },
			{ image: product6Image, title: product6Title, price: product6Price, onClick: onCard6Click },
			{ image: product7Image, title: product7Title, price: product7Price, onClick: onCard7Click },
			{ image: product8Image, title: product8Title, price: product8Price, onClick: onCard8Click },
		],
		[
			product1Image, product1Title, product1Price, onCard1Click,
			product2Image, product2Title, product2Price, onCard2Click,
			product3Image, product3Title, product3Price, onCard3Click,
			product4Image, product4Title, product4Price, onCard4Click,
			product5Image, product5Title, product5Price, onCard5Click,
			product6Image, product6Title, product6Price, onCard6Click,
			product7Image, product7Title, product7Price, onCard7Click,
			product8Image, product8Title, product8Price, onCard8Click,
		],
	);

	const align: React.CSSProperties =
		contentAlign === 'end'
			? { justifyContent: 'flex-end', textAlign: 'right' }
			: contentAlign === 'center'
				? { justifyContent: 'center', textAlign: 'center' }
				: { justifyContent: 'flex-start', textAlign: 'left' };

	return (
		<>
			<crazygl-stage
				style={
					{
						position: 'absolute',
						inset: 0,
						zIndex: 0,
						overflow: 'hidden',
						background: `radial-gradient(120% 90% at 50% 18%, ${bgTop} 0%, ${bgBottom} 78%)`,
					} as React.CSSProperties
				}
			>
				{mounted ? (
					<React.Suspense fallback={null}>
						<CarouselStage
							rootRef={rootRef}
							size={size}
							input={input}
							seed={seed}
							reducedMotion={reducedMotion}
							products={products}
							productCount={productCount}
							showLabels={showLabels}
							curveRadius={curveRadius}
							cardSpacing={cardSpacing}
							cardCornerRadius={cardCornerRadius}
							depthFalloff={depthFalloff}
							autoRotateSpeed={autoRotateSpeed}
							reflectionStrength={reflectionStrength}
							dragSensitivity={dragSensitivity}
							momentumDecay={momentumDecay}
							accentColor={accentColor}
							bgTop={bgTop}
							bgBottom={bgBottom}
						/>
					</React.Suspense>
				) : null}
			</crazygl-stage>
			<crazygl-content
				style={
					{
						position: 'absolute',
						inset: 0,
						display: 'flex',
						alignItems: 'center',
						zIndex: 1,
						pointerEvents: 'none',
						padding: `${paddingY}px ${paddingX}px`,
						...align,
					} as React.CSSProperties
				}
			>
				<div className="crazygl-collection-content">{content.node}</div>
			</crazygl-content>
		</>
	);
}

export { metadata };
export default function CollectionCarousel(props: any) {
	return <CrazyGLWrapper hero={CollectionCarouselHero} metadata={metadata as any} {...props} />;
}
