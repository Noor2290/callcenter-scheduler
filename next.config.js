/** @type {import('next').NextConfig} */
const nextConfig = {
  // v2: فحص TypeScript شغّال وقت البناء — أي خطأ أنواع يوقف النشر بدل ما يوصل للموقع
  // (قبل كان مطفي، وكان فيه خطأ مخفي في generate-multiple المحذوف)
  typescript: {
    ignoreBuildErrors: false,
  },
  // نبقي ESLint شغال أثناء البناء (القيمة الافتراضية)
  // eslint: { ignoreDuringBuilds: false },
};

module.exports = nextConfig;
