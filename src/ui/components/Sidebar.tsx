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
              + Topik Belajar Baru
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

            <section aria-label="Daftar Topik">
              <div className="rail-section-label">
                <span>Topik di Vault</span>
                <span>{topics.length}</span>
              </div>
              {loading ? (
                <p style={{ margin: "4px 8px", fontSize: "12.5px", color: "var(--text-muted)" }}>
                  Memuat daftar topik dari Vault...
                </p>
              ) : topics.length === 0 ? (
                <p style={{ margin: "4px 8px", fontSize: "12.5px", color: "var(--text-muted)" }}>
                  Folder 008 - LearnHarness masih kosong. Klik tombol di atas untuk mulai topik pertama.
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
            aria-label="Topik Belajar Baru"
            title="Topik Belajar Baru"
          >
            +
          </button>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label="Ganti Tema"
            title="Ganti Tema"
          >
            {theme === "dark" ? "L" : "D"}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenSettings}
            aria-label="Pengaturan"
            title="Pengaturan"
          >
            S
          </button>
        </div>
      )}
    </aside>
  );
}
