/**
 * Small inline images standing in for logos heel stored for MCP servers, so
 * `pnpm ui:preview` shows the stored-logo state without a server. Real pages
 * load them from `/connections/:alias/icon`.
 */

/** A 32 px orange disc with a white cross. */
export const SAMPLE_LOGO_LIGHT =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAdElEQVR42u3XUQ6AIAwDUA7Gnbz/F14Al9UNVkib8GtfiOhoTQEznj6sVVa8DIIWp0Ki5SFEVvkvRHY5hHA97CsZiFKAezsDABNRCoBeqCBgioDLvBFAgPMBu46hvoT6G9IMJBQjGcVQSjGWU1xMaK5m1+YF2ZI1puK7SeoAAAAASUVORK5CYII=";

/** A 32 px near-black mark on a transparent ground: a dark logo, to check it stays visible in dark mode. */
export const SAMPLE_LOGO_DARK =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAMElEQVR42u3TsQ0AQAgDMVbI/sPyE3xHg7Cl9NekCvhI0pMTIEDAvgDwAgECBMAZD+52fpCMV0f6AAAAAElFTkSuQmCC";
