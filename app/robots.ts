import type { MetadataRoute } from "next";

const AI_CRAWLERS = [
  "GPTBot",
  "ChatGPT-User",
  "OAI-SearchBot",
  "CCBot",
  "anthropic-ai",
  "ClaudeBot",
  "Claude-Web",
  "Google-Extended",
  "Bytespider",
  "PerplexityBot",
  "Amazonbot",
  "Meta-ExternalAgent",
  "FacebookBot",
  "Applebot-Extended",
  "cohere-ai",
  "Diffbot",
  "Omgilibot",
  "ImagesiftBot"
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      ...AI_CRAWLERS.map(userAgent => ({
        userAgent,
        disallow: "/"
      })),
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/"]
      }
    ]
  };
}
