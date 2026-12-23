// @ts-check
import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';
import rehypeCollapsibleSections from './src/plugins/rehype-collapsible-sections.mjs';
import rehypeEpisodes from './src/plugins/rehype-episodes.mjs';
import rehypeQuotes from './src/plugins/rehype-quotes.mjs';

// https://astro.build/config
export default defineConfig({
  // Public origin. On Vercel the SSR request URL resolves to localhost, so
  // anything building an absolute link (e.g. /api/reading) must use this.
  site: 'https://youtube-to-ebook-seven.vercel.app',
  output: 'static',
  adapter: vercel(),
  markdown: {
    // Turns quotes the wrong way round in Korean; rehypeQuotes does it instead.
    smartypants: false,
    // In this order: collapse each section behind its summary line (which
    // reads the raw [[...]] markers), then curl the quotes, then pair each
    // episode's English and Korean articles.
    rehypePlugins: [rehypeCollapsibleSections, rehypeQuotes, rehypeEpisodes],
  },
});
