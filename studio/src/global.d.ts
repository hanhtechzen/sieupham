export {};

declare global {
  interface Window {
    studioDesktop?: {
      isElectron?: boolean;
      selectFolder: () => Promise<string | null>;
    };
  }
}
