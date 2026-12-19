# Google OAuth verification — Veyro

## Current implementation

Veyro uses Google Identity Services in the browser.

- `openid email profile` is requested for Google sign-in and basic profile display.
- `https://www.googleapis.com/auth/youtube.force-ssl` is requested separately, only when the user opens a YouTube-account feature.
- The YouTube scope is used by these implemented YouTube Data API v3 operations:
  - `subscriptions.list`: show the signed-in user's subscriptions.
  - `subscriptions.insert`: subscribe to a channel.
  - `playlists.list`: show the signed-in user's playlists.
  - `playlistItems.insert`: add a video to a playlist.
  - `videos.rate`: submit the user's like/dislike rating.
- Public search, public video metadata, thumbnails and playback do not request the YouTube OAuth scope. Public metadata uses the server-side YouTube Data API key; playback uses the media gateway.
- The current implementation does not upload or delete videos, or edit comments or captions.
- The YouTube access token is kept in page memory, sent over HTTPS in an Authorization header to Veyro's API gateway, and forwarded to Google for the requested API call. It is not intentionally written to local storage or logged by the application. Disconnecting the account revokes the in-memory tokens where Google GIS supports revocation.

## Scope justification for Google's form

Paste this into the “How will the scopes be used?” field:

> Veyro is an independent YouTube client. This scope is requested only when a user explicitly chooses a YouTube-account feature. Veyro uses YouTube Data API v3 to display the signed-in user's subscriptions and playlists, subscribe to a channel, record the user's like/dislike rating, and add a video to a playlist. These are user-directed read/write actions on the user's own YouTube account. Public video search, metadata, thumbnails and playback do not use this scope. Veyro does not upload or delete videos, or edit comments or captions. The access token is held in browser memory, sent over HTTPS to Veyro's API gateway, and forwarded to Google only for the requested API call. Veyro does not intentionally persist or log OAuth tokens. Google user data is used only to provide the requested features, is not sold, and is not used for advertising.

## Demo video recording checklist

Record the real deployed Veyro site at `https://veyro-pk4d.onrender.com`. Use a test Google account that you control. Do not show passwords, recovery codes, or other secrets.

1. Start on Veyro's home page. Show the Veyro name and normal public browsing/search.
2. Open Settings and show the Google sign-in configuration and the public Privacy Policy and Terms links.
3. Start Google sign-in. Record the complete Google consent flow for `openid email profile`.
4. Return to Veyro and open a feature that needs YouTube account access (Subscriptions or Playlists). Record the complete second consent flow and make sure the consent screen is in English and visibly includes the exact `youtube.force-ssl` scope.
5. Demonstrate each operation covered by that scope: view subscriptions, view playlists, subscribe to a channel, like a video, and add a video to a playlist. Use a test channel/video/playlist and avoid making unwanted changes to a personal account.
6. Show that public browsing and playback work without requesting the YouTube account scope.
7. Optionally show the account disconnect action and explain that users can revoke access in Google Account security settings.
8. Keep the recording unlisted/publicly accessible to Google's reviewers. Include every OAuth client assigned to this Google Cloud project if there is more than one.

The video should show the same deployed app and branding as the OAuth consent configuration. Google's guidance asks for the end-to-end OAuth grant, the complete consent screen in English, and the app features that use the requested scopes.

## Submission checklist

- [ ] OAuth app is in Production.
- [ ] Branding, support contact, authorized domain, privacy policy URL and terms URL are current.
- [ ] Data Access lists every scope actually requested by the app: `openid`, `email`, `profile`, and `https://www.googleapis.com/auth/youtube.force-ssl`.
- [ ] Scope justification above is submitted.
- [ ] Demo video shows both OAuth flows and every feature using the YouTube scope.
- [ ] Submit for Verification and monitor the project-owner email for review questions.

## Official Google guidance

- [Submitting your app for verification](https://support.google.com/cloud/answer/13461325)
- [Demo video requirements](https://support.google.com/cloud/answer/13804565)
- [YouTube Data API authentication and scopes](https://developers.google.com/youtube/data/guides/authentication)
- [subscriptions.insert scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/subscriptions/insert)
- [playlistItems.insert scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/insert)
- [videos.rate scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/videos/rate)
