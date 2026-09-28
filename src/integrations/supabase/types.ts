export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      attendance: {
        Row: {
          block_no: number | null
          device_hash: string | null
          enrollment_no: string
          id: string
          marked_at: string
          prev_hash: string | null
          record_hash: string | null
          session_id: string
          student_id: string | null
          student_name: string
          subject_id: string
          teacher_id: string
        }
        Insert: {
          block_no?: number | null
          device_hash?: string | null
          enrollment_no: string
          id?: string
          marked_at?: string
          prev_hash?: string | null
          record_hash?: string | null
          session_id: string
          student_id?: string | null
          student_name: string
          subject_id: string
          teacher_id: string
        }
        Update: {
          block_no?: number | null
          device_hash?: string | null
          enrollment_no?: string
          id?: string
          marked_at?: string
          prev_hash?: string | null
          record_hash?: string | null
          session_id?: string
          student_id?: string | null
          student_name?: string
          subject_id?: string
          teacher_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "attendance_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendance_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendance_subject_id_fkey"
            columns: ["subject_id"]
            isOneToOne: false
            referencedRelation: "subjects"
            referencedColumns: ["id"]
          },
        ]
      }
      device_flags: {
        Row: {
          created_at: string
          id: string
          kind: string
          reason: string
          session_id: string | null
          student_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          kind: string
          reason: string
          session_id?: string | null
          student_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          reason?: string
          session_id?: string | null
          student_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_flags_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_flags_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      rebind_requests: {
        Row: {
          created_at: string
          decided_at: string | null
          decided_by: string | null
          decided_role: string | null
          id: string
          new_token_hash: string
          new_ua_hash: string
          reason: string
          status: string
          student_id: string
        }
        Insert: {
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decided_role?: string | null
          id?: string
          new_token_hash: string
          new_ua_hash: string
          reason: string
          status?: string
          student_id: string
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decided_role?: string | null
          id?: string
          new_token_hash?: string
          new_ua_hash?: string
          reason?: string
          status?: string
          student_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rebind_requests_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      sessions: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          secret: string
          started_at: string
          status: string
          subject_id: string
          teacher_id: string
        }
        Insert: {
          created_at?: string
          expires_at?: string
          id?: string
          secret?: string
          started_at?: string
          status?: string
          subject_id: string
          teacher_id?: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          secret?: string
          started_at?: string
          status?: string
          subject_id?: string
          teacher_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sessions_subject_id_fkey"
            columns: ["subject_id"]
            isOneToOne: false
            referencedRelation: "subjects"
            referencedColumns: ["id"]
          },
        ]
      }
      student_activation: {
        Row: {
          code: string
          student_id: string
        }
        Insert: {
          code: string
          student_id: string
        }
        Update: {
          code?: string
          student_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "student_activation_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: true
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      student_devices: {
        Row: {
          active: boolean
          created_at: string
          id: string
          revoked_at: string | null
          student_id: string
          token_hash: string
          ua_hash: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          revoked_at?: string | null
          student_id: string
          token_hash: string
          ua_hash: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          revoked_at?: string | null
          student_id?: string
          token_hash?: string
          ua_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "student_devices_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      student_subjects: {
        Row: {
          student_id: string
          subject_code: string
        }
        Insert: {
          student_id: string
          subject_code: string
        }
        Update: {
          student_id?: string
          subject_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "student_subjects_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      students: {
        Row: {
          activated_at: string | null
          course: string | null
          created_at: string
          enrollment_no: string
          id: string
          name: string
          semester: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          activated_at?: string | null
          course?: string | null
          created_at?: string
          enrollment_no: string
          id?: string
          name: string
          semester?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          activated_at?: string | null
          course?: string | null
          created_at?: string
          enrollment_no?: string
          id?: string
          name?: string
          semester?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      subjects: {
        Row: {
          code: string | null
          course: string | null
          created_at: string
          id: string
          name: string
          semester: string | null
          teacher_id: string
        }
        Insert: {
          code?: string | null
          course?: string | null
          created_at?: string
          id?: string
          name: string
          semester?: string | null
          teacher_id?: string
        }
        Update: {
          code?: string | null
          course?: string | null
          created_at?: string
          id?: string
          name?: string
          semester?: string | null
          teacher_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      _record_hash: {
        Args: {
          _blk: number
          _enr: string
          _prev: string
          _sid: string
          _ts: string
        }
        Returns: string
      }
      _sha: { Args: { _t: string }; Returns: string }
      _token_for: {
        Args: { _secret: string; _sid: string; _win: number }
        Returns: string
      }
      check_in: {
        Args: { _claim: string; _device_token: string; _session_id: string }
        Returns: Json
      }
      checkin_info: {
        Args: { _session_id: string }
        Returns: {
          open: boolean
          subject_code: string
          subject_name: string
        }[]
      }
      claim_checkin: {
        Args: { _session_id: string; _token: string }
        Returns: string
      }
      decide_rebind: {
        Args: { _approve: boolean; _request_id: string }
        Returns: undefined
      }
      device_status: { Args: { _device_token: string }; Returns: Json }
      ensure_staff_role: { Args: never; Returns: undefined }
      faculty_sees_student: { Args: { _sid: string }; Returns: boolean }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      import_roster: { Args: { _rows: Json }; Returns: number }
      my_student_id: { Args: never; Returns: string }
      qr_state: {
        Args: { _session_id: string }
        Returns: {
          expires_at: string
          seconds_left: number
          status: string
          token: string
        }[]
      }
      request_rebind: {
        Args: { _device_token: string; _reason: string; _ua: string }
        Returns: undefined
      }
      start_session: {
        Args: { _minutes?: number; _subject_id: string }
        Returns: string
      }
      verify_record: { Args: { _block: number }; Returns: Json }
    }
    Enums: {
      app_role: "student" | "faculty" | "coordinator" | "dean"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["student", "faculty", "coordinator", "dean"],
    },
  },
} as const
