'use client';
import { useParams } from 'next/navigation';
import { DatabaseDetailPage } from '@/components/databases/pages';
export default function Page() { const { id } = useParams<{ id: string }>(); return <DatabaseDetailPage kind="MARIADB" id={id} />; }
