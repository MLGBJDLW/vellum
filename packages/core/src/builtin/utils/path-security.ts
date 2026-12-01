/**
 * Path Security Utilities
 *
 * Provides path validation and sanitization to prevent
 * path traversal attacks and ensure safe file operations.
 *
 * @module builtin/utils/path-security
 */

import { lstatSync, realpathSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

import { ProtectedFilesManager } from "../../permission/protected-files.js";

const protectedFiles = new ProtectedFilesManager();

function isProtectedPath(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && isWithinWorkingDir(target, root) && protectedFiles.isProtected(rel);
}

/**
 * Result of secure path validation that resolves symlinks.
 */
export interface PathSecurityResult {
  /** Whether the path is safely within the working directory */
  safe: boolean;
  /** The real (symlink-resolved) absolute path */
  realPath: string;
  /** Whether the original path was a symbolic link or junction */
  isSymlink: boolean;
}

/**
 * Sanitizes and normalizes a file path.
 *
 * - Resolves relative paths (., ..)
 * - Normalizes path separators
 * - Removes redundant separators
 * - Handles both Windows and Unix path formats
 *
 * @param filePath - The path to sanitize
 * @returns The normalized, sanitized path
 *
 * @example
 * ```typescript
 * sanitizePath('./foo/../bar/./baz')  // '/absolute/path/to/bar/baz'
 * sanitizePath('foo//bar')             // '/absolute/path/to/foo/bar'
 * sanitizePath('C:\\Users\\..\\foo')   // 'C:\\foo' (Windows)
 * ```
 */
export function sanitizePath(filePath: string): string {
  // Normalize the path (resolves . and .. and normalizes separators)
  const normalized = normalize(filePath);

  // If the path is absolute, just return the normalized version
  if (isAbsolute(normalized)) {
    return normalized;
  }

  // For relative paths, resolve against CWD to get absolute path
  return resolve(normalized);
}

/**
 * Checks if a path is safely within the specified working directory.
 *
 * Prevents path traversal attacks by ensuring the resolved path
 * doesn't escape the working directory boundary.
 *
 * @deprecated Use `isWithinWorkingDirSecure()` or `isWithinWorkingDirSecureSync()` instead.
 * This function only performs lexical path resolution and does NOT resolve symbolic links
 * or Windows junctions, making it vulnerable to symlink-based path traversal attacks.
 *
 * @param filePath - The path to check (can be relative or absolute)
 * @param workingDir - The working directory boundary
 * @returns `true` if path is within workingDir, `false` otherwise
 *
 * @example
 * ```typescript
 * isWithinWorkingDir('./src/file.ts', '/project')      // true
 * isWithinWorkingDir('../../../etc/passwd', '/project') // false
 * isWithinWorkingDir('/other/path', '/project')         // false
 * isWithinWorkingDir('/project/sub/file', '/project')   // true
 * ```
 */
export function isWithinWorkingDir(filePath: string, workingDir: string): boolean {
  const child = relative(resolve(workingDir), resolve(workingDir, filePath));
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

// Only append components known not to exist. An existing dangling symlink, an
// inaccessible ancestor or a filesystem error cannot authorize a prospective write.
async function resolveExistingAncestor(target: string): Promise<string> {
  let current = target;
  while (true) {
    try {
      await lstat(current);
      break;
    } catch (error) {
      const parent = dirname(current);
      if (!missing(error) || parent === current) throw error;
      current = parent;
    }
  }
  return resolve(await realpath(current), relative(current, target));
}

function resolveExistingAncestorSync(target: string): string {
  let current = target;
  while (true) {
    try {
      lstatSync(current);
      break;
    } catch (error) {
      const parent = dirname(current);
      if (!missing(error) || parent === current) throw error;
      current = parent;
    }
  }
  return resolve(realpathSync(current), relative(current, target));
}

export async function isWithinWorkingDirSecure(
  filePath: string,
  workingDir: string
): Promise<PathSecurityResult> {
  const target = resolve(workingDir, filePath);
  try {
    const [root, realPath] = await Promise.all([
      resolveExistingAncestor(resolve(workingDir)),
      resolveExistingAncestor(target),
    ]);
    const isSymlink = await lstat(target).then(
      (stat) => stat.isSymbolicLink(),
      () => false
    );
    return { safe: isWithinWorkingDir(realPath, root), realPath, isSymlink };
  } catch {
    return { safe: false, realPath: target, isSymlink: false };
  }
}

export function isWithinWorkingDirSecureSync(
  filePath: string,
  workingDir: string
): PathSecurityResult {
  const target = resolve(workingDir, filePath);
  try {
    const root = resolveExistingAncestorSync(resolve(workingDir));
    const realPath = resolveExistingAncestorSync(target);
    const isSymlink = lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
    return { safe: isWithinWorkingDir(realPath, root), realPath, isSymlink };
  } catch {
    return { safe: false, realPath: target, isSymlink: false };
  }
}

/** Resolve the parent but preserve the final entry for unlink and rename. */
export function validateMutableEntry(
  filePath: string,
  workingDir: string
): ReturnType<typeof validatePath> {
  const target = resolve(workingDir, filePath);
  const parent = validatePath(dirname(target), workingDir);
  if (!basename(target) || relative(resolve(workingDir), target) === "" || !parent.valid) {
    return {
      valid: false,
      sanitizedPath: target,
      error: "Target must be an entry inside the working directory",
    };
  }
  const entry = join(parent.sanitizedPath, basename(target));
  if (isProtectedPath(target, resolve(workingDir)) || protectedFiles.isProtected(entry)) {
    return { valid: false, sanitizedPath: entry, error: "Protected file access denied" };
  }
  return { valid: true, sanitizedPath: entry };
}

/**
 * Validates a path for security concerns and returns the sanitized version.
 *
 * @param filePath - The path to validate
 * @param workingDir - The working directory boundary
 * @returns Object with validation result and sanitized path
 *
 * @example
 * ```typescript
 * const result = validatePath('./src/file.ts', '/project');
 * if (result.valid) {
 *   // Use result.sanitizedPath safely
 * }
 * ```
 */
export function validatePath(
  filePath: string,
  workingDir: string
): {
  valid: boolean;
  sanitizedPath: string;
  error?: string;
} {
  const sanitizedPath = isAbsolute(filePath)
    ? sanitizePath(filePath)
    : sanitizePath(resolve(workingDir, filePath));

  try {
    const root = resolveExistingAncestorSync(resolve(workingDir));
    const realPath = resolveExistingAncestorSync(sanitizedPath);
    if (isWithinWorkingDir(realPath, root)) {
      if (isProtectedPath(sanitizedPath, resolve(workingDir)) || isProtectedPath(realPath, root)) {
        return { valid: false, sanitizedPath: realPath, error: "Protected file access denied" };
      }
      return { valid: true, sanitizedPath: realPath };
    }
  } catch {
    // Deny access if the filesystem cannot establish containment.
  }
  return {
    valid: false,
    sanitizedPath,
    error: `Path "${filePath}" escapes working directory "${workingDir}" or cannot be resolved`,
  };
}
