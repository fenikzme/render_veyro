# Google OAuth verification — Veyro

## Current implementation

Veyro uses Google Identity Services in three separate permission steps:

1. `openid email profile` — Google sign-in and basic profile display.
2. `https://www.googleapis.com/auth/youtube.readonly` — requested only to display the signed-in user's subscriptions and playlists.
3. `https://www.googleapis.com/auth/youtube.force-ssl` — requested only when the user explicitly chooses a write action:
   - subscribe to a channel (`subscriptions.insert`);
   - submit a like/dislike rating (`videos.rate`);
   - add a video to a playlist (`playlistItems.insert`).

The read-only scope is used for `subscriptions.list` and `playlists.list`. The write scope is not requested just to browse a user's subscriptions or playlists. A read-only grant cannot perform the three write actions, so Veyro asks for the write scope only when one of those actions is selected.

Veyro does not upload or delete videos, or edit comments or captions. Public search, public video metadata, thumbnails and playback do not request the YouTube account scopes. Public metadata uses the server-side YouTube Data API key; playback uses the media gateway.

Access tokens are held in page memory, sent over HTTPS in an Authorization header to Veyro's API gateway, and forwarded to Google only for the requested YouTube API operation. Veyro does not intentionally write tokens to local storage, persist them on its servers, or include them in application logs. Reloading the page clears the in-memory tokens.

## Scope justification for Google's form

Paste this into the “How will the scopes be used?” field:

> Veyro is an independent YouTube client. The app first requests the read-only YouTube scope only when a user opens their subscriptions or playlists. It uses this scope with YouTube Data API v3 methods subscriptions.list and playlists.list to display the signed-in user's own data.
>
> Veyro requests the YouTube write scope only after the user explicitly chooses to subscribe to a channel, like/dislike a video, or add a video to a playlist. These actions use subscriptions.insert, videos.rate, and playlistItems.insert. The read-only scope cannot perform these write operations, so it is insufficient for those user-requested actions. Veyro does not request write access merely to display subscriptions or playlists.
>
> Veyro does not upload or delete videos, or edit comments or captions. Public search, public video metadata, thumbnails and playback do not use either YouTube account scope. The access token is held in browser memory, sent over HTTPS to Veyro's API gateway, and forwarded to Google only for the requested API call. Veyro does not intentionally persist or log OAuth tokens. Google user data is used only to provide the requested features, is not sold, and is not used for advertising.

## Demo video recording checklist

Record the real deployed Veyro site at `https://veyro-pk4d.onrender.com`. Use a test Google account that you control. Do not show passwords, recovery codes, or other secrets.

1. Start on Veyro's home page. Show the Veyro name and normal public browsing/search.
2. Open Settings and show the Google sign-in configuration and the public Privacy Policy and Terms links.
3. Start Google sign-in. Record the complete Google consent flow for `openid email profile`.
4. Return to Veyro and open Subscriptions or Playlists. Record the complete read-only consent flow and show `youtube.readonly`.
5. Open a video and choose Subscribe, Like, or Add to playlist. Record the separate write consent flow and show `youtube.force-ssl`.
6. Demonstrate the operations covered by the scopes: view subscriptions, view playlists, subscribe to a channel, like a video, and add a video to a playlist. Use a test channel/video/playlist and avoid making unwanted changes to a personal account.
7. Show that public browsing and playback do not request either YouTube account scope.
8. Optionally show the account disconnect action and explain that users can revoke access in Google Account security settings.
9. Keep the recording unlisted/publicly accessible to Google's reviewers. Include every OAuth client assigned to this Google Cloud project if there is more than one.

Google's demo video guidance requires the end-to-end OAuth grant, each distinct consent workflow, the complete consent screens in English, and the app features that use the requested scopes.

## Submission checklist

- [ ] OAuth app is in Production.
- [ ] Branding, support contact, authorized domain, privacy policy URL and terms URL are current.
- [ ] Data Access lists every scope actually requested by the app: `openid`, `email`, `profile`, `https://www.googleapis.com/auth/youtube.readonly`, and `https://www.googleapis.com/auth/youtube.force-ssl`.
- [ ] Scope justification above is submitted.
- [ ] Demo video shows the identity, read-only and write consent flows, and every feature using the YouTube scopes.
- [ ] Submit for Verification and monitor the project-owner email for review questions.

## Official Google guidance

- [Submitting your app for verification](https://support.google.com/cloud/answer/13461325)
- [Demo video requirements](https://support.google.com/cloud/answer/13804565)
- [YouTube Data API authentication and scopes](https://developers.google.com/youtube/data/guides/authentication)
- [subscriptions.list scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/subscriptions/list)
- [playlists.list scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/playlists/list)
- [subscriptions.insert scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/subscriptions/insert)
- [playlistItems.insert scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/insert)
- [videos.rate scope requirements](https://developers.google.com/youtube/data/reference/rest/v3/videos/rate)
