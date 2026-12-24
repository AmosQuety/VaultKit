import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { registerWebFile } from './files';

export interface PickedFile {
  uri: string;
  name: string;
  type?: string;
  size: number;
}

/** Any file from the device (documents, PDFs, videos, images). */
export async function pickDocuments(): Promise<PickedFile[]> {
  const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (res.canceled) return [];
  return res.assets.map((a) => {
    const file = (a as unknown as { file?: File }).file;
    if (Platform.OS === 'web' && file) return { uri: registerWebFile(file), name: file.name, type: file.type || a.mimeType, size: file.size };
    return { uri: a.uri, name: a.name, type: a.mimeType, size: a.size ?? 0 };
  });
}

/** Photos and videos from the gallery. On the web this is the same file dialog. */
export async function pickMedia(): Promise<PickedFile[]> {
  if (Platform.OS === 'web') return pickDocuments();
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) throw new Error('VaultKit needs access to your photos to upload them. You can allow it in Settings.');
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.All, allowsMultipleSelection: true, quality: 1 });
  if (res.canceled) return [];
  return res.assets.map((a, i) => ({
    uri: a.uri,
    name: a.fileName ?? `photo-${Date.now()}-${i}.${a.type === 'video' ? 'mp4' : 'jpg'}`,
    type: a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg'),
    size: a.fileSize ?? 0
  }));
}
