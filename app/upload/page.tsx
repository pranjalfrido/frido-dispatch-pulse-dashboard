import type { Metadata } from "next";
import Uploader from "@/components/Uploader";

export const metadata: Metadata = { title: "Upload data · Frido Dispatch Pulse" };

export default function UploadPage() {
  return <Uploader />;
}
