# Keep kotlinx.serialization generated serializers
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** { *** Companion; }
-keepclasseswithmembers class kotlinx.serialization.json.** { kotlinx.serialization.KSerializer serializer(...); }
-keep,includedescriptorclasses class com.facetext.android.**$$serializer { *; }
-keepclassmembers class com.facetext.android.** { *** Companion; }
-keepclasseswithmembers class com.facetext.android.** { kotlinx.serialization.KSerializer serializer(...); }
