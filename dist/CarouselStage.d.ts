import * as React from 'react';
interface ProductSlot {
    image: string;
    title: string;
    price: string;
    onClick: string | ((e: any) => void) | undefined | null;
}
interface StageProps {
    rootRef: React.RefObject<HTMLElement | null>;
    size: {
        width: number;
        height: number;
        dpr: number;
    };
    input: {
        x: number;
        y: number;
        active: boolean;
    };
    seed: number;
    reducedMotion: boolean;
    products: ProductSlot[];
    productCount: number;
    showLabels: boolean;
    curveRadius: number;
    cardSpacing: number;
    cardCornerRadius: number;
    depthFalloff: number;
    autoRotateSpeed: number;
    reflectionStrength: number;
    dragSensitivity: number;
    momentumDecay: number;
    accentColor: string;
    bgTop: string;
    bgBottom: string;
}
export default function CarouselStage(props: StageProps): import("react/jsx-runtime").JSX.Element;
export {};
