import type { ReactNode, SVGProps } from 'react';

const Icon = ({ children, ...p }: SVGProps<SVGSVGElement> & { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    {children}
  </svg>
);

type P = SVGProps<SVGSVGElement>;

/* Dashboard tell-tales follow the ISO 2575 pictograms drivers already know. */
export const EngineIcon = (p: P) => (
  <Icon {...p}>
    <path d="M7 9h2l2-2h4v2h2l2 2v2h2v-3M7 9v8h2l2 2h6l2-2v-2M7 13H3M3 10v6M10 4h6M13 4v3" />
  </Icon>
);
export const BatteryIcon = (p: P) => (
  <Icon {...p}>
    <path d="M3 8h18v11H3zM6 8V5h3v3M15 8V5h3v3M6 13h4M14 13h4M16 11v4" />
  </Icon>
);
export const BrakeIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="6.5" />
    <path d="M4.5 5.5a10 10 0 0 0 0 13M19.5 5.5a10 10 0 0 1 0 13M12 8.8v4M12 15.4v.1" />
  </Icon>
);
export const DoorIcon = (p: P) => (
  <Icon {...p}>
    <path d="M8 3h8l1.5 5v11.5H6.5V8zM7 9h10M7.5 16h9M6.5 11 2 14M17.5 11 22 14" />
  </Icon>
);
export const LampIcon = (p: P) => (
  <Icon {...p}>
    <path d="M12 5c5 0 9 3 9 7s-4 7-9 7c-1.5-2-2-4.500-2-7s.5-5 2-7zM7 7.500 2.500 8.500M7 12H2.500M7 16.500l-4.500-1" />
  </Icon>
);
export const SkidIcon = (p: P) => (
  <Icon {...p}>
    <path d="M7 12V8.500L9 4h6l2 4.500V12zM8.500 9h7M8 17c2 1-2 2.500 0 4M16 17c2 1-2 2.500 0 4" />
  </Icon>
);
export const PauseIcon = (p: P) => (
  <Icon {...p}>
    <path d="M8 5v14M16 5v14" strokeWidth="3" />
  </Icon>
);
export const SoundIcon = ({ off, ...p }: P & { off: boolean }) => (
  <Icon {...p}>
    <path d="M4 9.500v5h3.500L12 19V5L7.500 9.500z" />
    {off ? <path d="m16 9.500 5 5M21 9.500l-5 5" /> : <path d="M15.500 9a4.500 4.500 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11" />}
  </Icon>
);
export const CameraIcon = (p: P) => (
  <Icon {...p}>
    <path d="M3 8h4l1.500-2.500h7L17 8h4v11H3z" />
    <circle cx="12" cy="13" r="3.500" />
  </Icon>
);
export const HornIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 10v4h3l7 4V6l-7 4zM17.500 9.500c1.200 1.500 1.200 3.500 0 5M20 7c2.200 3 2.200 7 0 10" />
  </Icon>
);
export const ResetIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4.500 12a7.500 7.500 0 1 0 2.300-5.400L4 9.300M4 4.500v4.800h4.800" />
  </Icon>
);
export const LockIcon = (p: P) => (
  <Icon {...p}>
    <path d="M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3" />
  </Icon>
);
