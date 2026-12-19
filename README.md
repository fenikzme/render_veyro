# Veyro — YouTube client

Veyro is a client interface for YouTube, not a separate video platform. It uses YouTube Data API v3 for public metadata and the official embedded player for playback.

## Deploy on Render

1. Create a Google Cloud project and enable YouTube Data API v3.
2. Create an API key. Do not put it in browser code or commit it to this repository.
3. In Render, create a Blueprint from this repository. Render reads `render.yaml` and starts the Node service.
4. Set `YOUTUBE_API_KEY` in the Render environment and deploy.
5. For account features, create a Google OAuth 2.0 Web client ID, configure the deployed Veyro origin in Google Cloud, and enter the client ID in Veyro Settings.

The Node server serves the static client and forwards only allowlisted YouTube Data API requests. It does not proxy the embedded video stream, change device-wide routing, or function as a VPN. Render availability and access from any particular network are not guaranteed.

## Run locally

Requires Node.js 20 or newer:

```bash
npm start
```

Open `http://localhost:3000`. Set `YOUTUBE_API_KEY` in the environment to enable API-backed content.

## Notes

- Never commit API keys, OAuth tokens, or other credentials.
- OAuth bearer tokens are forwarded only to the official YouTube Data API for authenticated requests.
- Download support uses a third-party provider and may be unavailable; only save content you own or are authorized to download, and follow applicable terms.
- This project has not yet been live-tested against YouTube or Render in this environment.
