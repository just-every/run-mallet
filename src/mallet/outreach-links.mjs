export function redactDeclinedOutreachLinks(content) {
 return content.replace(/https?:\/\/[^\s<>]+?(?:\/declined-email\/|\/book\?declined=)[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,'[private link]')
}
