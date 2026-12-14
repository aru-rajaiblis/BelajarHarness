import type { DueReviewItem, TopicSummary } from "../../core/types.ts";
import { PHASE_META } from "../../core/types.ts";

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  topics: TopicSummary[];
  activeTopicId: string | null;
  dueItems: DueReviewItem[];
  loading: boolean;
  theme: "light" | "dark";
  onSelectTopic: (id: string) => void;
  onDeleteTopic: (id: string) => void;
  onStartDueReview: (item: DueReviewItem) => void;
  onOpenNewTopic: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export function Sidebar({
  collapsed,
  onToggleCollapse,
  topics,
  activeTopicId,
  dueItems,
  loading,
  theme,
  onSelectTopic,
  onDeleteTopic,
  onStartDueReview,
  onOpenNewTopic,
  onToggleTheme,
  onOpenSettings,
}: SidebarProps) {
  return (
    <aside className="rail" aria-label="Navigasi Topik Belajar">
      <div className="rail-header">
        {!collapsed && (
          <div className="brand-mark">
            <span className="brand-title">BelajarHarness</span>
          </div>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Buka sidebar topik" : "Tutup sidebar topik"}
          title={collapsed ? "Buka sidebar" : "Lipat sidebar"}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
            <line x1="6" y1="2.5" x2="6" y2="13.5" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
      </div>

      {!collapsed ? (
        <>
          <div className="rail-actions">
            <button type="button" className="btn-primary" onClick={onOpenNewTopic}>
              + Sesi Belajar Baru
            </button>
          </div>

          <div className="rail-scroll">
            <section aria-label="Jadwal Review Hari Ini">
              <div className="rail-section-label">
                <span>Due Today</span>
                <span>{dueItems.length}</span>
              </div>
              {dueItems.length === 0 ? (
                <p style={{ margin: "2px 8px", fontSize: "12px", color: "var(--text-muted)" }}>
                  Tidak ada konsep jatuh tempo hari ini.
                </p>
              ) : (
                <div className="due-list">
                  {dueItems.map((item) => (
                    <button
                      key={`${item.topicId}:${item.nodeId}`}
                      type="button"
                      className="due-item"
                      onClick={() => onStartDueReview(item)}
                    >
                      <span className="due-item-title">{item.nodeTitle}</span>
                      <span className="due-item-meta">
                        {item.topicTitle} / Tahap {item.recallStage}
                        {item.overdueDays > 0 ? ` (+${item.overdueDays}h)` : " (hari ini)"}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section aria-label="Daftar Sesi Belajar">
              <div className="rail-section-label">
                <span>Sesi Belajar</span>
                <span>{topics.length}</span>
              </div>
              {loading ? (
                <p style={{ margin: "4px 8px", fontSize: "12.5px", color: "var(--text-muted)" }}>
                  Memuat daftar topik dari Vault...
                </p>
              ) : topics.length === 0 ? (
                <p style={{ margin: "4px 8px", fontSize: "12.5px", color: "var(--text-muted)" }}>
                  Belum ada riwayat topik. Mulai langsung dengan mengetik di layar chat.
                </p>
              ) : (
                <div className="topic-list">
                  {topics.map((topic) => {
                    const active = topic.id === activeTopicId;
                    return (
                      <div key={topic.id} className="topic-row">
                        <button
                          type="button"
                          className={`topic-btn ${active ? "active" : ""}`}
                          onClick={() => onSelectTopic(topic.id)}
                          aria-current={active ? "page" : undefined}
                        >
                          <span className="topic-btn-title">{topic.title}</span>
                          <span className="topic-btn-meta">
                            <span>{PHASE_META[topic.phase].shortLabel}</span>
                            <span>
                              {topic.verifiedCount}/{topic.nodeCount} teruji
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Hapus topik ${topic.title}`}
                          title="Hapus topik"
                          onClick={() => onDeleteTopic(topic.id)}
                        >
                          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path
                              d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                            />
                          </svg>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <div className="rail-footer">
            <button
              type="button"
              className="btn-ghost"
              onClick={onToggleTheme}
              aria-label={`Ganti ke mode ${theme === "dark" ? "terang" : "gelap"}`}
            >
              {theme === "dark" ? "Mode Terang" : "Mode Gelap"}
            </button>
            <button type="button" className="btn-ghost" onClick={onOpenSettings}>
              Pengaturan
            </button>
          </div>
        </>
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "10px",
            padding: "12px 6px",
            flex: 1,
          }}
        >
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenNewTopic}
            aria-label="Sesi Belajar Baru"
            title="Sesi Belajar Baru"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 3.25V12.75M3.25 8H12.75"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Ganti ke Mode Terang" : "Ganti ke Mode Gelap"}
            title={theme === "dark" ? "Mode Terang" : "Mode Gelap"}
          >
            {theme === "dark" ? (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="2.75" stroke="currentColor" strokeWidth="1.4" />
                <path
                  d="M8 1.75V3.25M8 12.75V14.25M1.75 8H3.25M12.75 8H14.25M3.6 3.6L4.65 4.65M11.35 11.35L12.4 12.4M12.4 3.6L11.35 4.65M4.65 11.35L3.6 12.4"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M12.8 9.9A5.25 5.25 0 0 1 6.1 3.2a5.5 5.5 0 1 0 6.7 6.7Z"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenSettings}
            aria-label="Pengaturan"
            title="Pengaturan"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M8 2V3.3M8 12.7V14M2 8H3.3M12.7 8H14M3.75 3.75L4.7 4.7M11.3 11.3L12.25 12.25M12.25 3.75L11.3 4.7M4.7 11.3L3.75 12.25"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      )}
    </aside>
  );
}
