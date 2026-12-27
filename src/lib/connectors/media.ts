export function parseMediaUrls(
  mediaUrls: unknown,
  legacyMediaUrl: unknown
): { urls: string[]; error?: string } {
  if (mediaUrls === null || mediaUrls === undefined || mediaUrls === '') {
    return {
      urls: typeof legacyMediaUrl === 'string' && legacyMediaUrl ? [legacyMediaUrl] : [],
    };
  }

  let parsed: unknown;
  try {
    parsed = typeof mediaUrls === 'string' ? JSON.parse(mediaUrls) : mediaUrls;
  } catch {
    return { urls: [], error: 'Post media_urls is not valid JSON' };
  }

  if (!Array.isArray(parsed) || parsed.some((url) => typeof url !== 'string')) {
    return { urls: [], error: 'Post media_urls must be an array of image URLs' };
  }

  const urls = parsed.filter((url): url is string => url.length > 0);
  return {
    urls: urls.length > 0
      ? urls
      : typeof legacyMediaUrl === 'string' && legacyMediaUrl
        ? [legacyMediaUrl]
        : [],
  };
}
