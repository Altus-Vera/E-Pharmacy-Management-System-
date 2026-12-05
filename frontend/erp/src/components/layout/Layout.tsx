import { Outlet } from "react-router-dom";
import { Header } from "./Header";
import { Sidebar } from "./Sidebar";
import { StaffDeclaration } from "../StaffDeclaration";
import styles from "./Layout.module.css";

export function Layout() {
  return (
    <div className={styles.layout}>
      <StaffDeclaration />
      <Header />
      <Sidebar />
      <main className={styles.main}>
        <div className={styles.content}>
          <Outlet />
        </div>
      </main>
    </div>
  );
}
