import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

// BlockList compares numeric addresses, including IPv4-mapped forms.
const blockedAddresses = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blockedAddresses.addSubnet(address, prefix, "ipv4");
blockedAddresses.addAddress("168.63.129.16", "ipv4");
for (const [address, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blockedAddresses.addSubnet(address, prefix, "ipv6");

export function isPrivateIP(ip: string): boolean {
  const address = ip.replace(/^\[|\]$/g, "");
  const family = isIP(address);
  return family !== 0 && blockedAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Check if IP is the unspecified address (0.0.0.0 or ::)
 */
export function isUnspecifiedIP(ip: string): boolean {
  const normalized = ip.toLowerCase();
  return normalized === "0.0.0.0" || normalized === "::" || normalized === "0:0:0:0:0:0:0:0";
}

/**
 * Normalize an IP address that may be obfuscated
 * Handles decimal encoding, octal, hex, and other tricks
 *
 * @param ip - Potentially obfuscated IP string
 * @returns Normalized IP string or null if not a valid IP
 */
export function normalizeIP(ip: string): string | null {
  ip = ip.replace(/^\[|\]$/g, "");
  // Handle decimal-encoded IP (e.g., 2130706433 = 127.0.0.1)
  const decimalMatch = /^(\d+)$/.exec(ip);
  if (decimalMatch?.[1]) {
    const num = parseInt(decimalMatch[1], 10);
    if (num >= 0 && num <= 0xffffffff) {
      return [(num >>> 24) & 0xff, (num >>> 16) & 0xff, (num >>> 8) & 0xff, num & 0xff].join(".");
    }
  }

  // Handle octal-encoded IP (e.g., 0177.0.0.1 = 127.0.0.1)
  const octalMatch = /^(0[0-7]*)\.([0-7]+)\.([0-7]+)\.([0-7]+)$/.exec(ip);
  if (octalMatch) {
    const parts = octalMatch.slice(1).map((p) => parseInt(p, 8));
    if (parts.every((p) => p >= 0 && p <= 255)) {
      return parts.join(".");
    }
  }

  // Handle hex-encoded IP (e.g., 0x7f.0x0.0x0.0x1 = 127.0.0.1)
  const hexMatch = /^(0x[0-9a-f]+)\.(0x[0-9a-f]+)\.(0x[0-9a-f]+)\.(0x[0-9a-f]+)$/i.exec(ip);
  if (hexMatch) {
    const parts = hexMatch.slice(1).map((p) => parseInt(p, 16));
    if (parts.every((p) => p >= 0 && p <= 255)) {
      return parts.join(".");
    }
  }

  // Already a valid IP, return as-is
  if (isIP(ip) !== 0) {
    return ip;
  }

  return null;
}

/**
 * Result of URL validation with DNS
 */
export interface UrlValidationResult {
  valid: boolean;
  url: URL;
  resolvedIPs: string[];
  error?: string;
}

/**
 * Validate a URL with full SSRF protection including DNS resolution
 *
 * @param urlString - URL to validate
 * @param options - Validation options
 * @returns Validation result with resolved IPs
 */
export async function validateUrlWithDNS(
  urlString: string,
  options: {
    allowPrivateIPs?: boolean;
    timeout?: number;
  } = {}
): Promise<UrlValidationResult> {
  const { allowPrivateIPs = false, timeout = 5000 } = options;

  // Parse URL
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return {
      valid: false,
      url: null as unknown as URL,
      resolvedIPs: [],
      error: `Invalid URL: ${urlString}`,
    };
  }

  // Only allow http and https
  if (!["http:", "https:"].includes(url.protocol)) {
    return {
      valid: false,
      url,
      resolvedIPs: [],
      error: `Invalid protocol: ${url.protocol}`,
    };
  }

  if (url.username || url.password) {
    return { valid: false, url, resolvedIPs: [], error: "Embedded credentials are blocked" };
  }
  const hostname = url.hostname;

  // Check if hostname is already an IP
  const normalizedIP = normalizeIP(hostname);
  if (normalizedIP) {
    if (!allowPrivateIPs && isPrivateIP(normalizedIP)) {
      return {
        valid: false,
        url,
        resolvedIPs: [normalizedIP],
        error: `Private IP blocked: ${normalizedIP}`,
      };
    }
    return {
      valid: true,
      url,
      resolvedIPs: [normalizedIP],
    };
  }

  if (!allowPrivateIPs && isCloudMetadata(url).isMetadata) {
    return { valid: false, url, resolvedIPs: [], error: "Cloud metadata hostname blocked" };
  }

  // Resolve DNS with timeout
  const resolvedIPs: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      lookup(hostname, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DNS lookup timed out")), timeout);
      }),
    ]);
    if (!result.length) throw new Error("No addresses returned");

    for (const record of result) {
      resolvedIPs.push(record.address);
    }
  } catch (err) {
    const error = err as Error;
    return {
      valid: false,
      url,
      resolvedIPs: [],
      error: `DNS resolution failed: ${error.message}`,
    };
  } finally {
    clearTimeout(timer);
  }

  // Check all resolved IPs
  if (!allowPrivateIPs) {
    for (const ip of resolvedIPs) {
      if (isPrivateIP(ip)) {
        return {
          valid: false,
          url,
          resolvedIPs,
          error: `DNS rebinding detected: ${hostname} resolved to private IP ${ip}`,
        };
      }
    }
  }

  return {
    valid: true,
    url,
    resolvedIPs,
  };
}

/**
 * Cloud metadata endpoint patterns
 * These endpoints expose sensitive instance credentials
 */
const CLOUD_METADATA_ENDPOINTS = [
  // AWS
  { ip: "169.254.169.254", provider: "AWS" },
  { hostname: "instance-data", provider: "AWS" },
  // GCP
  { hostname: "metadata.google.internal", provider: "GCP" },
  { hostname: "metadata.goog", provider: "GCP" },
  { ip: "169.254.169.254", provider: "GCP" }, // GCP also uses this
  // Azure
  { ip: "169.254.169.254", provider: "Azure" },
  { hostname: "169.254.169.254", provider: "Azure" },
  // Azure IMDS special IP
  { ip: "168.63.129.16", provider: "Azure" },
  // Alibaba Cloud
  { ip: "100.100.100.200", provider: "Alibaba" },
  // DigitalOcean
  { ip: "169.254.169.254", provider: "DigitalOcean" },
  // Oracle Cloud
  { ip: "169.254.169.254", provider: "Oracle" },
  // Kubernetes
  { hostname: "kubernetes.default", provider: "Kubernetes" },
  { hostname: "kubernetes.default.svc", provider: "Kubernetes" },
];

/**
 * Result of cloud metadata check
 */
export interface CloudMetadataCheckResult {
  isMetadata: boolean;
  provider?: string;
  reason?: string;
}

/**
 * Check if a URL points to a cloud metadata endpoint
 *
 * @param url - URL to check (can be string or URL object)
 * @returns Check result with provider info if blocked
 */
export function isCloudMetadata(url: string | URL): CloudMetadataCheckResult {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return { isMetadata: false };
  }

  const hostname = parsed.hostname.toLowerCase();

  // Check known metadata IPs
  const normalizedIP = normalizeIP(hostname);
  if (normalizedIP) {
    for (const endpoint of CLOUD_METADATA_ENDPOINTS) {
      if ("ip" in endpoint && normalizedIP === endpoint.ip) {
        return {
          isMetadata: true,
          provider: endpoint.provider,
          reason: `Cloud metadata IP detected: ${normalizedIP}`,
        };
      }
    }
  }

  // Check known metadata hostnames
  for (const endpoint of CLOUD_METADATA_ENDPOINTS) {
    if ("hostname" in endpoint && endpoint.hostname) {
      const pattern = endpoint.hostname.toLowerCase();
      if (hostname === pattern || hostname.endsWith(`.${pattern}`)) {
        return {
          isMetadata: true,
          provider: endpoint.provider,
          reason: `Cloud metadata hostname detected: ${hostname}`,
        };
      }
    }
  }

  // Check for metadata paths (common patterns)
  const path = parsed.pathname.toLowerCase();
  if (
    path.includes("/latest/meta-data") ||
    path.includes("/metadata/instance") ||
    path.includes("/computemetadata/v1")
  ) {
    // Only flag if also hitting a metadata IP
    if (
      normalizedIP &&
      ["169.254.169.254", "168.63.129.16", "100.100.100.200"].includes(normalizedIP)
    ) {
      return {
        isMetadata: true,
        provider: "Unknown",
        reason: `Cloud metadata path pattern detected: ${path}`,
      };
    }
  }

  return { isMetadata: false };
}
