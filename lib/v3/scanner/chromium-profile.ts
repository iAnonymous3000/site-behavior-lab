/**
 * Playwright 1.66.1 passes its disabled features in one argument. Restore
 * Chromium's storage partitioning without touching any other default.
 * The browser fixture verifies both the effective switch and a nested
 * first-party frame separated from its top-level store by another site.
 */
const disabledFeatures = [
  "AvoidUnnecessaryBeforeUnloadCheckSync",
  "DestroyProfileOnBrowserClose",
  "HttpsUpgrades",
  "HttpsFirstBalancedModeAutoEnable",
  "LensOverlay",
  "MediaRouter",
  "PaintHolding",
  "SuppressFullscreenFromUnfocusedView",
  "ThirdPartyStoragePartitioning",
  "AvoidCorsURLLoaderRestartOnRedirect",
  "TcpPortRandomizationWin",
  "OptimizationHints",
  "NetworkTimeServiceQuerying",
  "AimEnabled",
  "PreconnectToSearch",
  "msForceBrowserSignIn",
  "msEdgeUpdateLaunchServicesPreferredVersion"
];

export function partitionedStorageProfileV3() {
  const flag = (features: string[]) => "--disable-features=" + features.join(",");
  return {
    ignoreDefaultArgs: [flag(disabledFeatures)],
    args: [flag(disabledFeatures.filter(feature => feature !== "ThirdPartyStoragePartitioning"))]
  };
}
