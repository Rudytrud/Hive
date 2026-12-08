import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
export const metadata: Metadata = { title: "Terms" };
export default function Page() {
  return (
    <>
      <PageHeader title="Terms" lede="Plain terms for using this site. Have a lawyer review them before mainnet." />
      <div className="shell max-w-[46rem] space-y-5 pb-10 text-[0.9375rem] leading-relaxed text-[#cfccc4] [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-ivory [&_a]:underline">
        <p>This is a draft. It has not been reviewed by a lawyer and is not final.</p>
        <h2>The site</h2>
        <p>Hive is an interface to public programs on Solana. It does not hold your funds or keys. Every transaction is signed in your own wallet, and transactions on Solana cannot be reversed.</p>
        <h2>Tokens you launch</h2>
        <p>You are responsible for any token you create, including its name, image and description, and for following the laws that apply to you. Do not use names, logos or likenesses you have no right to use.</p>
        <h2>No advice, no promises</h2>
        <p>Nothing here is financial, legal or tax advice. Buybacks and burns do not guarantee any price. The software is provided as is, without warranty.</p>
      </div>
    </>
  );
}
