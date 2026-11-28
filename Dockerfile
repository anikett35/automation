# Car automation + real Chrome (for the one-tap Dealersip login link). Runs on any always-on server.
FROM mcr.microsoft.com/playwright:v1.47.2-jammy
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./
COPY src ./src
ENV NODE_ENV=production PORT=4100 LOGIN_BROWSER_HEADLESS=0 STATE_FILE=state/automation-state.json
EXPOSE 4100
# xvfb gives Chrome a virtual screen, so it runs like a normal (not headless) browser.
CMD ["xvfb-run", "-a", "--server-args=-screen 0 1280x1024x24", "npm", "start"]
