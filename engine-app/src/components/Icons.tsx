/** Thin, consistent stroke icon set. No external icon dependency. */
import type { CSSProperties, ReactNode } from 'react';

export interface IconProps {
  size?: number;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
}

function Svg({ size = 16, className, style, children, strokeWidth = 1.5 }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const Icon = {
  Cube: (p: IconProps) => (
    <Svg {...p}><path d="M12 2.6 21 7.4v9.2L12 21.4 3 16.6V7.4z" /><path d="M3 7.4 12 12l9-4.6M12 12v9.4" /></Svg>
  ),
  Sphere: (p: IconProps) => (
    <Svg {...p}><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="9" ry="3.6" /><path d="M12 3c2.5 2.4 3.8 5.6 3.8 9S14.5 18.6 12 21c-2.5-2.4-3.8-5.6-3.8-9S9.5 5.4 12 3z" /></Svg>
  ),
  Cylinder: (p: IconProps) => (
    <Svg {...p}><ellipse cx="12" cy="5.5" rx="7" ry="2.6" /><path d="M5 5.5v13c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6v-13" /></Svg>
  ),
  Plane: (p: IconProps) => (
    <Svg {...p}><path d="M2.5 16.5 9 6.5h12.5L15 16.5z" /></Svg>
  ),
  Torus: (p: IconProps) => (
    <Svg {...p}><ellipse cx="12" cy="12" rx="9.2" ry="6" /><ellipse cx="12" cy="12" rx="4" ry="2.4" /></Svg>
  ),
  Cone: (p: IconProps) => (
    <Svg {...p}><path d="M12 3 20 19a8 2.6 0 0 1-16 0z" /><ellipse cx="12" cy="19" rx="8" ry="2.6" /></Svg>
  ),
  Capsule: (p: IconProps) => (
    <Svg {...p}><rect x="7" y="3" width="10" height="18" rx="5" /></Svg>
  ),
  Light: (p: IconProps) => (
    <Svg {...p}><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 1 3.6 10.8c-.4.3-.6.8-.6 1.2h-6c0-.4-.2-.9-.6-1.2A6 6 0 0 1 12 3z" /></Svg>
  ),
  Sun: (p: IconProps) => (
    <Svg {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M2 12h2M20 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4" /></Svg>
  ),
  Camera: (p: IconProps) => (
    <Svg {...p}><path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" /><circle cx="12" cy="13" r="3.4" /></Svg>
  ),
  Empty: (p: IconProps) => (
    <Svg {...p}><circle cx="12" cy="12" r="2.2" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /></Svg>
  ),
  Folder: (p: IconProps) => (
    <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2.4h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></Svg>
  ),
  Image: (p: IconProps) => (
    <Svg {...p}><rect x="3" y="4.5" width="18" height="15" rx="2" /><circle cx="8.6" cy="9.6" r="1.6" /><path d="M3.6 17.4 9 12.6l3.6 3.2 3-2.6 4.8 4.2" /></Svg>
  ),
  Music: (p: IconProps) => (
    <Svg {...p}><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.6" /><circle cx="17.5" cy="16" r="2.6" /></Svg>
  ),
  Model: (p: IconProps) => (
    <Svg {...p}><path d="M12 2.6 21 7.4v9.2L12 21.4 3 16.6V7.4z" /><path d="M7.2 9.6 12 12.2l4.8-2.6" /></Svg>
  ),
  Play: (p: IconProps) => (<Svg {...p}><path d="M7 4.5 19 12 7 19.5z" fill="currentColor" stroke="none" /></Svg>),
  Pause: (p: IconProps) => (<Svg {...p}><rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none" /></Svg>),
  Stop: (p: IconProps) => (<Svg {...p}><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" /></Svg>),
  Save: (p: IconProps) => (
    <Svg {...p}><path d="M4 5a2 2 0 0 1 2-2h9l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path d="M8 3v5h7V3M8 21v-6h8v6" /></Svg>
  ),
  Undo: (p: IconProps) => (<Svg {...p}><path d="M9 7H5V3" /><path d="M5 7a8 8 0 1 1-1.4 7" /></Svg>),
  Redo: (p: IconProps) => (<Svg {...p}><path d="M15 7h4V3" /><path d="M19 7a8 8 0 1 0 1.4 7" /></Svg>),
  Select: (p: IconProps) => (<Svg {...p}><path d="M5 3.5 19 11l-6.2 1.6L10 19z" /></Svg>),
  Move: (p: IconProps) => (
    <Svg {...p}><path d="M12 3v18M3 12h18M12 3 9.6 5.6M12 3l2.4 2.6M12 21l-2.4-2.6M12 21l2.4-2.6M3 12l2.6-2.4M3 12l2.6 2.4M21 12l-2.6-2.4M21 12l-2.6 2.4" /></Svg>
  ),
  Rotate: (p: IconProps) => (
    <Svg {...p}><path d="M20 12a8 8 0 1 1-2.6-5.9" /><path d="M20 4v4.4h-4.4" /></Svg>
  ),
  Scale: (p: IconProps) => (
    <Svg {...p}><path d="M4 20V9h11v11z" /><path d="M9 4h11v11" /><path d="M4 20 20 4" /></Svg>
  ),
  Build: (p: IconProps) => (<Svg {...p}><path d="M14.5 3.5 20.5 9.5 11 19H5v-6z" /><path d="m13 5 6 6" /></Svg>),
  Export: (p: IconProps) => (<Svg {...p}><path d="M12 3v12" /><path d="m7.5 10.5 4.5 4.5 4.5-4.5" /><path d="M4 20h16" /></Svg>),
  Settings: (p: IconProps) => (
    <Svg {...p}><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 7L4.5 6.9a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.6 1.6 0 0 0 20.9 10H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" /></Svg>
  ),
  ChevronRight: (p: IconProps) => (<Svg {...p}><path d="m9 5 7 7-7 7" /></Svg>),
  ChevronDown: (p: IconProps) => (<Svg {...p}><path d="m5 9 7 7 7-7" /></Svg>),
  ChevronLeft: (p: IconProps) => (<Svg {...p}><path d="m15 5-7 7 7 7" /></Svg>),
  Plus: (p: IconProps) => (<Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>),
  Minus: (p: IconProps) => (<Svg {...p}><path d="M5 12h14" /></Svg>),
  Trash: (p: IconProps) => (<Svg {...p}><path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 13h9.4l.8-13" /><path d="M10 11v5M14 11v5" /></Svg>),
  Eye: (p: IconProps) => (<Svg {...p}><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></Svg>),
  EyeOff: (p: IconProps) => (<Svg {...p}><path d="M4 4l16 16" /><path d="M9.9 6.2A9.4 9.4 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.6M6 7.8A17 17 0 0 0 2.5 12S6 18 12 18a9 9 0 0 0 3.6-.7" /></Svg>),
  Lock: (p: IconProps) => (<Svg {...p}><rect x="4.5" y="10" width="15" height="11" rx="2" /><path d="M8 10V7.5a4 4 0 0 1 8 0V10" /></Svg>),
  Unlock: (p: IconProps) => (<Svg {...p}><rect x="4.5" y="10" width="15" height="11" rx="2" /><path d="M8 10V7.5a4 4 0 0 1 7.6-1.7" /></Svg>),
  Search: (p: IconProps) => (<Svg {...p}><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></Svg>),
  Close: (p: IconProps) => (<Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>),
  Check: (p: IconProps) => (<Svg {...p}><path d="m4.5 12.5 5 5 10-11" /></Svg>),
  Warning: (p: IconProps) => (<Svg {...p}><path d="M12 3.5 22 20H2z" /><path d="M12 9.5v5M12 17.2v.3" /></Svg>),
  Info: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.6v.3" /></Svg>),
  Layers: (p: IconProps) => (<Svg {...p}><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5M3 17.5l9 5 9-5" /></Svg>),
  Code: (p: IconProps) => (<Svg {...p}><path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5" /></Svg>),
  Terminal: (p: IconProps) => (<Svg {...p}><rect x="2.5" y="4" width="19" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></Svg>),
  Clock: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5.2l3.4 2" /></Svg>),
  Grid: (p: IconProps) => (<Svg {...p}><path d="M3 3h18v18H3zM9 3v18M15 3v18M3 9h18M3 15h18" /></Svg>),
  Magnet: (p: IconProps) => (<Svg {...p}><path d="M7 3v9a5 5 0 0 0 10 0V3" /><path d="M7 8h4M13 8h4" /></Svg>),
  Focus: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="3" /><path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3" /></Svg>),
  Refresh: (p: IconProps) => (<Svg {...p}><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v4.5h-4.5" /></Svg>),
  Cloud: (p: IconProps) => (<Svg {...p}><path d="M7 18h10a4 4 0 0 0 .4-8A6 6 0 0 0 5.7 11 3.5 3.5 0 0 0 7 18z" /></Svg>),
  Agent: (p: IconProps) => (<Svg {...p}><rect x="4" y="7.5" width="16" height="11" rx="3" /><path d="M12 3.5v4M8.5 12.5v1.4M15.5 12.5v1.4" /></Svg>),
  Palette: (p: IconProps) => (<Svg {...p}><path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.9-.9 1.9-1.9 0-1.1-.9-1.7-.9-2.7 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4A8.7 8.7 0 0 0 12 3z" /><circle cx="7.6" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="9.6" cy="8" r="1.1" fill="currentColor" stroke="none" /><circle cx="14.2" cy="7.4" r="1.1" fill="currentColor" stroke="none" /></Svg>
  ),
  Sliders: (p: IconProps) => (<Svg {...p}><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h9M17 18h3" /><circle cx="16" cy="6" r="1.8" /><circle cx="10" cy="12" r="1.8" /><circle cx="15" cy="18" r="1.8" /></Svg>),
  Physics: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="3" /><ellipse cx="12" cy="12" rx="9.5" ry="4.2" transform="rotate(30 12 12)" /><ellipse cx="12" cy="12" rx="9.5" ry="4.2" transform="rotate(-30 12 12)" /></Svg>),
  Lab: (p: IconProps) => (<Svg {...p}><path d="M9 3h6" /><path d="M10 3v6L5 19a1.6 1.6 0 0 0 1.4 2.2h11.2A1.6 1.6 0 0 0 19 19L14 9V3" /><path d="M7.5 14h9" /></Svg>),
  File: (p: IconProps) => (<Svg {...p}><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></Svg>),
  Users: (p: IconProps) => (<Svg {...p}><circle cx="9" cy="8" r="3.4" /><path d="M3 20a6 6 0 0 1 12 0" /><path d="M16 5.2a3.4 3.4 0 0 1 0 6.6M17 14.4A6 6 0 0 1 21 20" /></Svg>),
  Key: (p: IconProps) => (<Svg {...p}><circle cx="8" cy="12" r="4" /><path d="M12 12h9M18 12v3M15 12v2.5" /></Svg>),
  Memory: (p: IconProps) => (<Svg {...p}><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M10 3v3M14 3v3M10 18v3M14 18v3M3 10h3M3 14h3M18 10h3M18 14h3" /></Svg>),
  Terrain: (p: IconProps) => (<Svg {...p}><path d="m2 19 6.5-9 4 5.4L15.5 11l6.5 8z" /></Svg>),
  Water: (p: IconProps) => (<Svg {...p}><path d="M2 8.5c2.5-2 4.5-2 7 0s4.5 2 7 0 4.5-2 6 0M2 14c2.5-2 4.5-2 7 0s4.5 2 7 0 4.5-2 6 0M2 19.5c2.5-2 4.5-2 7 0s4.5 2 7 0 4.5-2 6 0" /></Svg>),
  Particles: (p: IconProps) => (<Svg {...p}><circle cx="7" cy="8" r="1.6" /><circle cx="15" cy="6" r="1.2" /><circle cx="12" cy="13" r="2" /><circle cx="18" cy="14" r="1.4" /><circle cx="7" cy="17" r="1.3" /><circle cx="14" cy="19" r="1" /></Svg>),
  Character: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="5" r="2.6" /><path d="M12 8v7M8 10.5 12 9l4 1.5M12 15l-3 6M12 15l3 6" /></Svg>),
  ListTree: (p: IconProps) => (<Svg {...p}><path d="M4 4h6M4 12h6M4 20h6M14 4h6M14 12h6M14 20h6" /><path d="M10 4h4M10 12h4M10 20h4" strokeOpacity="0" /></Svg>),
  Play2: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="9" /><path d="m10 8.5 6 3.5-6 3.5z" fill="currentColor" stroke="none" /></Svg>),
  Download: (p: IconProps) => (<Svg {...p}><path d="M12 3v12M7.5 10.5 12 15l4.5-4.5M4 20h16" /></Svg>),
  Upload: (p: IconProps) => (<Svg {...p}><path d="M12 16V4M7.5 8.5 12 4l4.5 4.5M4 20h16" /></Svg>),
  Shield: (p: IconProps) => (<Svg {...p}><path d="M12 3 20 6v6c0 4.4-3.2 7.6-8 9-4.8-1.4-8-4.6-8-9V6z" /><path d="m9 12 2 2 4-4" /></Svg>),
  Braces: (p: IconProps) => (<Svg {...p}><path d="M9 4H7a2 2 0 0 0-2 2v3.2c0 1.2-.8 2.3-2 2.8 1.2.5 2 1.6 2 2.8V18a2 2 0 0 0 2 2h2M15 4h2a2 2 0 0 1 2 2v3.2c0 1.2.8 2.3 2 2.8-1.2.5-2 1.6-2 2.8V18a2 2 0 0 1-2 2h-2" /></Svg>),
  Sparkle: (p: IconProps) => (<Svg {...p}><path d="M12 3.5 13.7 9l5.5 1.7-5.5 1.7L12 18l-1.7-5.6L4.8 10.7 10.3 9z" /></Svg>),
  Link: (p: IconProps) => (<Svg {...p}><path d="M10 13.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.54 3.54 0 0 0-5-5L11 7.5" /><path d="M14 10.5a3.5 3.5 0 0 0-5 0L6.5 13a3.54 3.54 0 0 0 5 5L13 16.5" /></Svg>),
  Logout: (p: IconProps) => (<Svg {...p}><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 8 6 12l4 4M6 12h9" /></Svg>),  Copy: (p: IconProps) => (<Svg {...p}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M15 5.5A2.5 2.5 0 0 0 12.5 3H6a2 2 0 0 0-2 2v9.5A2.5 2.5 0 0 0 6.5 17" /></Svg>),
  Records: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="2.4" /><ellipse cx="12" cy="12" rx="9.2" ry="4" /><ellipse cx="12" cy="12" rx="9.2" ry="4" transform="rotate(60 12 12)" /><ellipse cx="12" cy="12" rx="9.2" ry="4" transform="rotate(-60 12 12)" /></Svg>),
  Bug: (p: IconProps) => (<Svg {...p}><rect x="7" y="8" width="10" height="12" rx="5" /><path d="M9 8a3 3 0 0 1 6 0M4 12h3M17 12h3M5 18l2.5-1.6M19 18l-2.5-1.6M5 8l2.6 1.4M19 8l-2.6 1.4" /></Svg>),
  Gauge: (p: IconProps) => (<Svg {...p}><path d="M4 18a8 8 0 1 1 16 0" /><path d="m12 14 4-4" /><circle cx="12" cy="18" r="1.4" /></Svg>),
  Console: (p: IconProps) => (<Svg {...p}><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="m7 10 2.5 2L7 14M12.5 15h4.5" /></Svg>),
  ChevronUp: (p: IconProps) => (<Svg {...p}><path d="m5 15 7-7 7 7" /></Svg>),
  Weather: (p: IconProps) => (<Svg {...p}><path d="M7 16h10a3.2 3.2 0 0 0 .3-6.4A5 5 0 0 0 7.6 8.4 3.4 3.4 0 0 0 7 16z" /><path d="M8 19.5 7 21M12 19.5 11 21M16 19.5 15 21" /></Svg>),
  Globe: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18z" /></Svg>),
  Record: (p: IconProps) => (<Svg {...p}><circle cx="12" cy="12" r="5.5" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="9" /></Svg>),
  Volume: (p: IconProps) => (<Svg {...p}><path d="M4 9.5h3L12 6v12l-5-3.5H4z" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /></Svg>),
  Collider: (p: IconProps) => (<Svg {...p}><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" strokeDasharray="2 2" /></Svg>),
  // --- extension-pack glyphs (props + parametric shapes) -------------------
  Tree: (p: IconProps) => (<Svg {...p}><path d="M12 3.4 7.6 10h8.8z" /><path d="M12 7.2 6.9 14.2h10.2z" /><path d="M12 14.2V21" /></Svg>),
  Rock: (p: IconProps) => (<Svg {...p}><path d="M4.4 17.2 7 8.6l5-2.4 5.6 3.4 2 7.6z" /><path d="M12 5.6v11.6M7.4 9.4 12 17.2l5.6-7.4" /></Svg>),
  House: (p: IconProps) => (<Svg {...p}><path d="M3.6 10.6 12 3.8l8.4 6.8" /><path d="M5.6 9.6v10h12.8v-10" /><path d="M10 19.6v-5h4v5" /></Svg>),
  Arch: (p: IconProps) => (<Svg {...p}><path d="M4.6 20V11a7.4 7.4 0 0 1 14.8 0v9" /><path d="M4.6 16h14.8" /></Svg>),
  Fence: (p: IconProps) => (<Svg {...p}><path d="M4 20V8l2-3 2 3v12M15 20V8l2-3 2 3v12" /><path d="M3 11.4h18M3 15.4h18" /></Svg>),
  Stairs: (p: IconProps) => (<Svg {...p}><path d="M3.4 20h4v-4h4.2v-4H16V8h4.6V4" /></Svg>),
  Wedge: (p: IconProps) => (<Svg {...p}><path d="M3.4 19.4h17.2L7.6 5.2z" /><path d="M7.6 5.2v14.2" /></Svg>),
  Hexagon: (p: IconProps) => (<Svg {...p}><path d="M12 3.2 19.6 7.6v8.8L12 20.8 4.4 16.4V7.6z" /></Svg>),
  Pyramid: (p: IconProps) => (<Svg {...p}><path d="M12 3.6 21 19.4H3z" /><path d="M12 3.6v15.8" /></Svg>),
  Ground: (p: IconProps) => (<Svg {...p}><path d="M2.6 16.8 12 12.2l9.4 4.6L12 21.4z" /><path d="M12 12.2V4.2" /></Svg>),
  CubeBox: (p: IconProps) => (<Svg {...p}><path d="M12 3.2 20 7.4v9.2l-8 4.2-8-4.2V7.4z" /><path d="M4 7.4 12 11.6l8-4.2M12 11.6v9.2" /></Svg>),
};

export type IconName = keyof typeof Icon;

const PRIMITIVE_ICONS: Record<string, IconName> = {
  box: 'Cube',
  sphere: 'Sphere',
  cylinder: 'Cylinder',
  cone: 'Cone',
  torus: 'Torus',
  capsule: 'Capsule',
  plane: 'Plane',
  disc: 'Plane',
  ground: 'Grid',
  water: 'Water',
  terrain: 'Terrain',
  empty: 'Empty',
  boxCollider: 'Cube',
  directionalLight: 'Sun',
  pointLight: 'Light',
  spotLight: 'Light',
  hemisphericLight: 'Light',
  camera: 'Camera',
  particleSystem: 'Particles',
  character: 'Character',
  wedge: 'Wedge',
  hexagon: 'Hexagon',
  staircase: 'Stairs',
  torusKnot: 'Torus',
  tube: 'Cylinder',
  pyramid: 'Pyramid',
  rock: 'Rock',
  tree: 'Tree',
  pineTree: 'Tree',
  bush: 'Tree',
  house: 'House',
  arch: 'Arch',
  pillar: 'Cylinder',
  fence: 'Fence',
};

export function PrimitiveIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  const name = PRIMITIVE_ICONS[kind] ?? 'Cube';
  const Cmp = Icon[name];
  return <Cmp size={size} />;
}
