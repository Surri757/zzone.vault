import { redirect } from "next/navigation";

/**
 * 账忘录（Paymory）是纯静态应用，放在 public/paymory/ 下独立运行。
 * 这个路由只负责把大厅里的 /paymory 落到静态入口，Service Worker 作用域仍是 /paymory/。
 */
export default function PaymoryEntry() {
  redirect("/paymory/index.html");
}
