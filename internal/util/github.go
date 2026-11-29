package util

import "xinugate/internal/githubauth"

// ResolveGitHubToken returns the GitHub API token in priority order:
// 1. GITHUB_TOKEN
// 2. github_token
// 3. GITSTORE_GIT_TOKEN (only if GITSTORE_GIT_URL points to github.com)
func ResolveGitHubToken() string {
	return githubauth.ResolveToken()
}
