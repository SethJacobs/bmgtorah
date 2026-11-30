import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "2mb" }, // files go straight to R2, not through the server
  },
  images: { unoptimized: true },
  // The podcast importer shrinks audio with ffmpeg; ship its binary with that route
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/admin/podcast/import": ["./node_modules/ffmpeg-static/**/*"],
    "/api/admin/reshrink": ["./node_modules/ffmpeg-static/**/*"],
  },
};

export default nextConfig;
