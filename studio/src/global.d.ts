export {};

declare global {
  interface Window {
    studioDesktop?: {
      isElectron?: boolean;
      selectFolder: () => Promise<string | null>;
      /** Opens a local path in Explorer, or an http(s) URL in the default browser. */
      openPath?: (targetPath: string) => Promise<boolean>;
    };
  }
}
