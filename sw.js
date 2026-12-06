// Make Me Smile のサービスワーカー
// ホーム画面への追加（PWA）と、スマホでの通知表示のために使う
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// 常に最新のファイルを取りにいく（キャッシュはしない）
self.addEventListener("fetch", () => {});

// 通知をタップしたらアプリの画面に戻る
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const client = clients.find((c) => "focus" in c);
      return client ? client.focus() : self.clients.openWindow("./");
    })
  );
});
